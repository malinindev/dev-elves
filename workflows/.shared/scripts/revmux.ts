// Runs one revmux review round and reduces its report to what a loop decides on.
// The review rules (.revmux/) are read from the commit the run started on (the `base` input, an
// engine-recorded output), so a change under review cannot rewrite the rules it is reviewed by.
// The pack's own profiles are laid on top.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { emit, input, packDir } from 'archon:script';

type Finding = {
  id: string;
  file?: string;
  line?: number;
  severity: string;
  title: string;
  body?: string;
  fix?: string;
  verdict?: string;
};
type Report = {
  sources?: { expected?: number; reported?: number; degraded?: string[] };
  findings?: Finding[];
  open_questions?: unknown[];
};

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const root = join(artifacts, 'revmux');
const tasksDir = join(root, 'tasks');
const task = input('task');
const SETUP_MS = 60 * 1000;
const profile = input('profile');

/** The review rules as of the start commit, with the pack's profiles on top, fresh for each round. */
function prepareConfig(): string {
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'config-'));
  const base = input('base');
  const listed = spawnSync('git', ['ls-tree', '-d', base, '.revmux'], { encoding: 'utf8', timeout: SETUP_MS });
  // Only a listing that ran says whether the project has rules; a failed one must not mean "none".
  if (listed.error || listed.status !== 0) throw new Error(`git ls-tree ${base} failed: ${listed.error?.message ?? listed.stderr.trim()}`);
  if (listed.stdout.trim()) {
    const archive = execFileSync('git', ['archive', '--format=tar', base, '.revmux'], { timeout: SETUP_MS });
    execFileSync('tar', ['-x', '-C', dir, '--strip-components=1'], { input: archive, timeout: SETUP_MS });
  }
  cpSync(join(packDir(), '.shared', 'revmux'), dir, { recursive: true });
  return dir;
}

// The review node times out after four hours (`timeout:` in each workflow), a guard against a hang
// revmux's own stall detection missed, which would fail the run. The rounds stop themselves before
// that and report the review as incomplete instead. A retry starts only with the time a review
// takes left; the setup of a round is quick and gets a limit.
const deadline = Date.now() + 230 * 60 * 1000;
const RETRY_MS = 10 * 60 * 1000;
type Attempt = { dir: string; report: Report | null; error: string };

/** One round. Any failure, of revmux or of writing its input, is returned as `error`, never thrown. */
function runRound(run: string, flags: string[] = []): Attempt {
  let dir = join(tasksDir, task, run);
  try {
    const configDir = prepareConfig();
    const created = JSON.parse(
      execFileSync('revmux', ['new', '--task', task, '--run', run, '--tasks-dir', tasksDir, '--config-dir', configDir], {
        encoding: 'utf8',
        timeout: SETUP_MS,
      }),
    );
    dir = created.round_dir;
    // Reviewers read files by absolute path; `context/` in the caller's text names the round's own copies.
    const contextDir = join(created.input_dir, 'context');
    const absolute = (text: string) => text.replaceAll('context/', `${contextDir}/`);
    writeFileSync(created.scope, absolute(input('scope')));
    const goal = input('goal');
    if (goal) writeFileSync(join(created.input_dir, 'goal.md'), absolute(goal));
    const context = input('context_files');
    if (context) {
      mkdirSync(contextDir, { recursive: true });
      for (const name of context.split(/[\n,]/).map(n => n.trim()).filter(Boolean)) {
        const file = isAbsolute(name) ? name : join(artifacts, name);
        if (existsSync(file)) cpSync(file, join(contextDir, name.split('/').pop() ?? 'context.md'));
      }
    }
    const result = spawnSync(
      'revmux',
      ['--task', task, '--run', run, '--tasks-dir', tasksDir, '--config-dir', configDir, '--workdir', process.cwd(),
        '--profile', profile, '--no-tui', ...flags],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: Math.max(deadline - Date.now(), 1) },
    );
    // The log is for reading later; a failure to keep it must not cost the review its findings.
    const logFailed = tryWrite(join(dir, 'stderr.log'), result.stderr ?? '');
    if (logFailed) console.error(`revmux's log could not be written to ${dir}: ${logFailed}`);
    if (result.error || result.signal) return { dir, report: null, error: `revmux was stopped: ${result.error?.message ?? result.signal}` };
    // Exit 1 means "findings were raised", a normal outcome. Only 2 is a tool error.
    if (result.status !== 0 && result.status !== 1) {
      const last = (result.stderr ?? '').trim().split('\n').pop() ?? '';
      return { dir, report: null, error: `revmux exited with ${result.status}: ${last.slice(0, 500)}` };
    }
    return { dir, report: JSON.parse(result.stdout) as Report, error: '' };
  } catch (error) {
    return { dir, report: null, error: error instanceof Error ? error.message : String(error) };
  }
}

/** Why a round that ran does not count, or an empty string when it does. */
function incomplete(attempt: Attempt): string {
  const r = attempt.report;
  if (!r) return attempt.error;
  const why = [];
  if ((r.sources?.reported ?? 0) !== (r.sources?.expected ?? -1)) {
    why.push(`${r.sources?.reported ?? 0} of ${r.sources?.expected ?? '?'} reviewers reported`);
  }
  if ((r.sources?.degraded ?? []).length > 0) why.push(`degraded: ${r.sources?.degraded?.join(', ')}`);
  const unverified = (r.findings ?? []).filter(f => f.verdict === 'unverified').length;
  if (unverified > 0) why.push(`${unverified} findings were not verified`);
  return why.join('; ');
}

function toMarkdown(findings: Finding[]) {
  if (findings.length === 0) return 'No findings.\n';
  return findings
    .map(f => {
      const where = f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : 'general';
      return `### ${f.severity.toUpperCase()} ${f.id}: ${f.title}\n\n- Where: ${where}\n- Verdict: ${f.verdict ?? 'n/a'}\n\n${f.body ?? ''}\n\nFix: ${f.fix ?? 'n/a'}\n`;
    })
    .join('\n');
}

/** Writes a file whole (a reader never sees part of it) and returns why it could not, or ''. */
function tryWrite(path: string, text: string): string {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(`${path}.tmp`, text);
    renameSync(`${path}.tmp`, path);
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

type Output = {
  complete: boolean;
  clean: boolean;
  blocking: number;
  minor: number;
  report: string;
  // Every finding of the round as JSON, for the remarks a loop leaves.
  list: string;
  serious: string;
  round: number;
  last: boolean;
};

function review(): Output {
  // Rounds are numbered per task. A resumed run reviews in a new directory (revmux refuses to
  // rerun one), but only a review that completed and wrote its findings in its round counts
  // against the review_rounds budget; an incomplete one writes `incomplete.md` instead.
  // A round is a directory named by its number (`01`, `01-retry`); revmux keeps `task.md` and may
  // keep other files beside them.
  const taskDir = join(tasksDir, task);
  const rounds = existsSync(taskDir)
    ? readdirSync(taskDir, { withFileTypes: true }).filter(e => e.isDirectory() && /^\d+/.test(e.name)).map(e => e.name)
    : [];
  const numbers = (names: string[]) => new Set(names.map(n => /^(\d+)/.exec(n)?.[1])).size;
  const name = String(numbers(rounds) + 1).padStart(2, '0');
  const wrote = (round: string) => statSync(join(taskDir, round, 'findings.md'), { throwIfNoEntry: false })?.isFile() ?? false;
  const round = numbers(rounds.filter(wrote)) + 1;
  // A round counts only when every reviewer reported and every finding was verified. One retry,
  // which groups verification by the reviewer that raised a finding: revmux names each directory
  // group's prompt file after its directories, and three deep ones exceed the file system's
  // 255-byte limit, which fails the same way on every attempt; reviewer names are short.
  const first = runRound(name);
  let attempt = first;
  if (incomplete(first) && deadline - Date.now() >= RETRY_MS) attempt = runRound(`${name}-retry`, ['--verify-group-by', 'source']);
  let why = incomplete(attempt);
  // When neither attempt completed, both report what their reviewers found: a serious finding of
  // an incomplete review still has to reach the person or the next fix.
  const earlier = why && attempt !== first ? (first.report?.findings ?? []).map(f => ({ ...f, id: `first-${f.id}` })) : [];
  // An open question is a decision for the author, not a defect: it never gates, and it reaches the
  // pull request's open remarks with the round's minor findings.
  const questions = (attempt.report?.open_questions ?? []).map((q, index): Finding => {
    const fields = typeof q === 'object' && q !== null ? (q as Record<string, unknown>) : {};
    const title = typeof q === 'string' ? q : String(fields.title ?? fields.question ?? fields.body ?? JSON.stringify(q));
    return { id: `q${index + 1}`, severity: 'question', title, file: typeof fields.file === 'string' ? fields.file : undefined, line: typeof fields.line === 'number' ? fields.line : undefined };
  });
  const findings = [...(attempt.report?.findings ?? []), ...earlier, ...questions];
  const blocking = findings.filter(f => f.severity === 'critical' || f.severity === 'major');
  const log = join(attempt.dir, 'stderr.log');
  const text = (reason: string) => {
    if (!reason) return toMarkdown(findings);
    const where = existsSync(log) ? ` Its log: ${log}` : '';
    const marked = earlier.length > 0 ? ` Findings marked \`first-\` are from the first attempt (${first.dir}).` : '';
    return `The review did not complete: ${reason}.${where}${marked}\n\n${toMarkdown(findings)}`;
  };
  let report = join(attempt.dir, why ? 'incomplete.md' : 'findings.md');
  let failed = tryWrite(report, text(why));
  if (failed) {
    // Only a report in its round counts as a review: written anywhere else, it is an incomplete one.
    why = [why, `its report could not be written to ${report} (${failed})`].filter(Boolean).join('; ');
    report = join(root, `${task}-${basename(attempt.dir)}-incomplete.md`);
    failed = tryWrite(report, text(why));
  }
  if (failed) {
    console.error(`The review did not complete: ${why}. Its report could not be written to ${report} either (${failed}).`);
    report = '';
  }
  const json = JSON.stringify(findings.map(f => ({ id: f.id, severity: f.severity, title: f.title, file: f.file ?? '', line: f.line ?? 0 })), null, 2);
  const listFailed = report ? tryWrite(report.replace(/\.md$/, '.json'), json) : 'no report';
  const list = listFailed ? '' : report.replace(/\.md$/, '.json');
  // The findings as JSON carry them to the fixer and the remarks: without them the round is no review.
  if (listFailed && !why) why = `its findings list could not be written (${listFailed})`;
  return {
    complete: !why,
    clean: !why && blocking.length === 0,
    blocking: blocking.length,
    minor: findings.length - blocking.length,
    report,
    list,
    // The critical and major findings by ID: a later check of the fix must settle each of them.
    serious: JSON.stringify(blocking.map(f => ({ id: f.id, title: f.title, file: f.file ?? '' }))),
    round,
    // The last round the review_rounds setting allows: a loop stops revising after it.
    last: round >= (Number(input('review_rounds')) || 3),
  };
}

// Anything that goes wrong is an incomplete review, never a failed node: a failed node fails the
// loop it is in, and with it the run.
let output: Output;
try {
  output = review();
} catch (error) {
  const why = error instanceof Error ? error.message : String(error);
  const report = join(root, `${task}-incomplete-${Date.now()}.md`);
  const failed = tryWrite(report, `The review did not complete: ${why}.\n`);
  if (failed) console.error(`The review did not complete: ${why}. Its report could not be written to ${report} (${failed}).`);
  output = { complete: false, clean: false, blocking: 0, minor: 0, report: failed ? '' : report, list: '', serious: '[]', round: 1, last: false };
}
emit(output);
