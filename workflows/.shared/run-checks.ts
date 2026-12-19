// Runs the project's check commands, no LLM, and logs them to a file of the run's artifacts. Each
// command runs in a shell of its own: chained in one shell, a `set -e` in the first would not stop
// it. Not a login shell: it would read the profile again and could put other programs first on
// PATH, such as a `claude` without the run's login.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// For all of a call's commands together.
export const CHECKS_TIMEOUT_MS = 45 * 60_000;

/** The commands in order, each once: `first` (when set) and then `main`. */
export const checkCommands = (first: string, main: string) => [...new Set([first.trim(), main.trim()].filter(Boolean))];

/** Runs the commands in order until one fails. With none, it passes and says it did not run. */
export function runChecks(commands: string[], label: string): { ran: boolean; passed: boolean; log: string } {
  if (commands.length === 0) return { ran: false, passed: true, log: '' };
  const dir = join(process.env.ARTIFACTS_DIR ?? '', 'checks');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${label}-${Date.now()}.log`);
  const deadline = Date.now() + CHECKS_TIMEOUT_MS;
  let output = '';
  let passed = true;
  for (const command of commands) {
    const result = spawnSync('bash', ['-c', command], { encoding: 'utf8', timeout: Math.max(deadline - Date.now(), 1), maxBuffer: 256 * 1024 * 1024 });
    output += `$ ${command}\n${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}\n`;
    // A command killed at the deadline can still exit 0 from its own signal handler.
    if (result.error || result.status !== 0) {
      passed = false;
      break;
    }
  }
  writeFileSync(log, output);
  return { ran: true, passed, log };
}
