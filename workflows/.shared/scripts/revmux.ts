// Runs one revmux review round and reduces its report to what a loop decides on.
// The review rules (.revmux/) are read from the commit the run started on (the `base` input, an
// engine-recorded output), so a change under review cannot rewrite the rules it is reviewed by.
// The pack's own profiles are laid on top.
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
const profile = input('profile');

/** The review rules as of the start commit, with the pack's profiles on top, fresh for each round. */
function prepareConfig(): string {
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'config-'));
  const base = input('base');
  const listed = spawnSync('git', ['ls-tree', '-d', base, '.revmux'], { encoding: 'utf8' });
  if (listed.stdout.trim()) {
    const archive = execFileSync('git', ['archive', '--format=tar', base, '.revmux']);
    execFileSync('tar', ['-x', '-C', dir, '--strip-components=1'], { input: archive });
  }
  cpSync(join(packDir(), '.shared', 'revmux'), dir, { recursive: true });
  return dir;
}

function runRound(run: string, configDir: string, flags: string[] = []) {
  const created = JSON.parse(
    execFileSync('revmux', ['new', '--task', task, '--run', run, '--tasks-dir', tasksDir, '--config-dir', configDir], {
      encoding: 'utf8',
    }),
  );
  // Reviewers read files by absolute path; `context/` in the caller's text names the round's own copies.
  const dir = join(created.input_dir, 'context');
  const absolute = (text: string) => text.replaceAll('context/', `${dir}/`);
  writeFileSync(created.scope, absolute(input('scope')));
  const goal = input('goal');
  if (goal) writeFileSync(join(created.input_dir, 'goal.md'), absolute(goal));
  const context = input('context_files');
  if (context) {
    mkdirSync(dir, { recursive: true });
    for (const name of context.split(/[\n,]/).map(n => n.trim()).filter(Boolean)) {
      const file = join(artifacts, name);
      if (existsSync(file)) cpSync(file, join(dir, name.split('/').pop() ?? 'context.md'));
    }
  }
  const result = spawnSync(
    'revmux',
    ['--task', task, '--run', run, '--tasks-dir', tasksDir, '--config-dir', configDir, '--workdir', process.cwd(),
      '--profile', profile, '--no-tui', ...flags],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  writeFileSync(join(created.round_dir, 'stderr.log'), result.stderr ?? '');
  // Exit 1 means "findings were raised", a normal outcome. Only 2 is a tool error.
  if (result.status !== 0 && result.status !== 1) return { dir: created.round_dir, report: null as Report | null };
  return { dir: created.round_dir, report: JSON.parse(result.stdout) as Report };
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
// one), but only a review that wrote its findings counts against the review_rounds budget.
const taskDir = join(tasksDir, task);
const entries = existsSync(taskDir) ? readdirSync(taskDir) : [];
const numbers = (names: string[]) => new Set(names.map(n => /^(\d+)/.exec(n)?.[1]).filter(Boolean)).size;
const name = String(numbers(entries) + 1).padStart(2, '0');
const round = numbers(entries.filter(n => existsSync(join(taskDir, n, 'findings.md')))) + 1;
// A round counts only when every reviewer reported and every finding was verified. One retry.
let attempt = runRound(name, prepareConfig());
const complete = (r: Report | null) =>
  r !== null &&
  (r.sources?.reported ?? 0) === (r.sources?.expected ?? -1) &&
  (r.sources?.degraded ?? []).length === 0 &&
  !(r.findings ?? []).some(f => f.verdict === 'unverified');
// The retry groups verification by the reviewer that raised a finding. revmux names each
// directory group's prompt file after its directories, and three deep ones exceed the file system's
// 255-byte limit, which fails the same way on every attempt; reviewer names are short.
if (!complete(attempt.report)) attempt = runRound(`${name}-retry`, prepareConfig(), ['--verify-group-by', 'source']);

const findings = attempt.report?.findings ?? [];
const blocking = findings.filter(f => f.severity === 'critical' || f.severity === 'major');
const reportPath = join(attempt.dir, 'findings.md');
writeFileSync(reportPath, toMarkdown(findings));
emit({
  complete: complete(attempt.report),
  clean: complete(attempt.report) && blocking.length === 0,
  blocking: blocking.length,
  minor: findings.length - blocking.length,
  report: reportPath,
  // The critical and major findings by ID: a later check of the fix must settle each of them.
  serious: JSON.stringify(blocking.map(f => ({ id: f.id, title: f.title, file: f.file ?? '' }))),
  round,
  // The last round the review_rounds setting allows: a loop stops revising after it.
  last: round >= (Number(input('review_rounds')) || 3),
});
