// Runs one revmux review round and reduces its report to what a loop decides on.
// The review rules (.revmux/) are read from the commit the run started on (the `base` input, an
// engine-recorded output), so a change under review cannot rewrite the rules it is reviewed by.
// The pack's own profiles are laid on top.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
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
  if (listed.stdout.trim()) {
    const archive = execFileSync('git', ['archive', '--format=tar', base, '.revmux'], { timeout: SETUP_MS });
    execFileSync('tar', ['-x', '-C', dir, '--strip-components=1'], { input: archive, timeout: SETUP_MS });
  }
  cpSync(join(packDir(), '.shared', 'revmux'), dir, { recursive: true });
  return dir;
}

// The review node times out after an hour (`timeout:` in each workflow), which would fail the run.
// The rounds stop themselves before that and report the review as incomplete instead. A retry
// starts only with the time a review takes left; the setup of a round is quick and gets a limit.
const deadline = Date.now() + 55 * 60 * 1000;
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
        const file = join(artifacts, name);
        if (existsSync(file)) cpSync(file, join(contextDir, name.split('/').pop() ?? 'context.md'));
      }
    }
    const result = spawnSync(
      'revmux',
      ['--task', task, '--run', run, '--tasks-dir', tasksDir, '--config-dir', configDir, '--workdir', process.cwd(),
        '--profile', profile, '--no-tui', ...flags],
      { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: Math.max(deadline - Date.now(), 1) },
    );
    writeFileSync(join(dir, 'stderr.log'), result.stderr ?? '');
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

// Rounds are numbered per task. A resumed run reviews in a new directory (revmux refuses to rerun
// one), but only a review that completed and wrote its findings counts against the review_rounds
// budget; an incomplete one writes `incomplete.md` instead.
const taskDir = join(tasksDir, task);
const entries = existsSync(taskDir) ? readdirSync(taskDir) : [];
const numbers = (names: string[]) => new Set(names.map(n => /^(\d+)/.exec(n)?.[1]).filter(Boolean)).size;
const name = String(numbers(entries) + 1).padStart(2, '0');
const round = numbers(entries.filter(n => existsSync(join(taskDir, n, 'findings.md')))) + 1;
// A round counts only when every reviewer reported and every finding was verified. One retry,
// which groups verification by the reviewer that raised a finding: revmux names each directory
// group's prompt file after its directories, and three deep ones exceed the file system's 255-byte
// limit, which fails the same way on every attempt; reviewer names are short.
const first = runRound(name);
let attempt = first;
if (incomplete(first) && deadline - Date.now() >= RETRY_MS) attempt = runRound(`${name}-retry`, ['--verify-group-by', 'source']);
const why = incomplete(attempt);
// A retry that got no report keeps what the first attempt's reviewers found: a serious finding
// from a review that did not complete still has to reach the person or the next fix.
const reported = attempt.report ? attempt : first;
const findings = reported.report?.findings ?? [];
const blocking = findings.filter(f => f.severity === 'critical' || f.severity === 'major');

/** Writes the report into the round, or next to the rounds when the round cannot be written. */
function writeReport(text: string): string {
  const places = [join(attempt.dir, why ? 'incomplete.md' : 'findings.md'), join(root, `${task}-${basename(attempt.dir)}-${why ? 'incomplete' : 'findings'}.md`)];
  for (const path of places) {
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
      return path;
    } catch {
      // The next place; with none left, the output still says the review did not complete.
    }
  }
  return '';
}
const log = join(attempt.dir, 'stderr.log');
const from = reported === attempt ? '' : ` The findings below are from the first attempt (${first.dir}).`;
const header = why ? `The review did not complete: ${why}.${existsSync(log) ? ` Its log: ${log}` : ''}${from}\n\n` : '';
const reportPath = writeReport(header + toMarkdown(findings));
emit({
  complete: !why,
  clean: !why && blocking.length === 0,
  blocking: blocking.length,
  minor: findings.length - blocking.length,
  report: reportPath,
  // The critical and major findings by ID: a later check of the fix must settle each of them.
  serious: JSON.stringify(blocking.map(f => ({ id: f.id, title: f.title, file: f.file ?? '' }))),
  round,
  // The last round the review_rounds setting allows: a loop stops revising after it.
  last: round >= (Number(input('review_rounds')) || 3),
});
