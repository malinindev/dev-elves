// Runs the project's check commands, no LLM, and logs them to a file of the run's artifacts. Each
// command runs in a shell of its own: chained in one shell, a `set -e` in the first would not stop
// it. Not a login shell: it would read the profile again and could put other programs first on
// PATH, such as a `claude` without the run's login. Commands that passed on a clean checkout of
// the same commit, against the same base branch, are not run again: a step taken back leaves code
// that passed already. The commit and not its tree, since a check may read the commit messages; the
// base, since diff-based commands choose what to check from it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// For all of a call's commands together.
export const CHECKS_TIMEOUT_MS = 45 * 60_000;

/** The commands in order, each once: `first` (when set) and then `main`. */
export const checkCommands = (first: string, main: string) => [...new Set([first.trim(), main.trim()].filter(Boolean))];

/** Runs the commands in order until one fails. With none, it passes and says it did not run. */
export function runChecks(commands: string[], label: string, { timeout = CHECKS_TIMEOUT_MS, env = {} }: { timeout?: number; env?: Record<string, string> } = {}): { ran: boolean; passed: boolean; log: string } {
  if (commands.length === 0) return { ran: false, passed: true, log: '' };
  const dir = join(process.env.ARTIFACTS_DIR ?? '', 'checks');
  mkdirSync(dir, { recursive: true });
  const passedFile = join(dir, 'passed.json');
  const key = cleanCommit() && checksKey(commands);
  const passedLogs = existsSync(passedFile) ? (JSON.parse(readFileSync(passedFile, 'utf8')) as Record<string, string>) : {};
  if (key && passedLogs[key]) return { ran: true, passed: true, log: passedLogs[key] };
  const log = join(dir, `${label}-${Date.now()}.log`);
  const deadline = Date.now() + timeout;
  let output = '';
  let passed = true;
  for (const command of commands) {
    const result = spawnSync('bash', ['-c', command], { encoding: 'utf8', env: { ...process.env, ...env }, timeout: Math.max(deadline - Date.now(), 1), maxBuffer: 256 * 1024 * 1024 });
    output += `$ ${command}\n${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}\n`;
    // A command killed at the deadline can still exit 0 from its own signal handler.
    if (result.error || result.status !== 0) {
      passed = false;
      break;
    }
  }
  writeFileSync(log, output);
  // Only a checkout that was clean before and after: a check that wrote files judged other code.
  if (passed && key && cleanCommit() && key === checksKey(commands)) {
    writeFileSync(passedFile, JSON.stringify({ ...passedLogs, [key]: log }, null, 2));
  }
  return { ran: true, passed, log };
}

const checksKey = (commands: string[]) => {
  const base = spawnSync('git', ['rev-parse', `origin/${process.env.BASE_BRANCH ?? ''}`], { encoding: 'utf8' }).stdout.trim();
  return createHash('sha256').update(JSON.stringify({ commit: cleanCommit(), base, commands })).digest('hex');
};

/** The checkout's commit when nothing is changed or untracked, else ''. */
function cleanCommit(): string {
  const status = spawnSync('git', ['status', '--porcelain'], { encoding: 'utf8' });
  if (status.status !== 0 || status.stdout.trim()) return '';
  return spawnSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
}
