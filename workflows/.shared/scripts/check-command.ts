// Runs the project's own check commands (no LLM) and reports pass or fail.
// `fallback` runs when `command` is empty; `first`, when set and different, runs before it and
// must pass too. Each command runs in a shell of its own: chained in one shell, a `set -e` in the
// first would not stop it. With none, the project configured no command: the step passes and
// says it did not run.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

// For all of them together, under the step's own timeout.
const TIMEOUT_MS = 45 * 60_000;
const main = input('command').trim() || input('fallback').trim();
const commands = [...new Set([input('first').trim(), main].filter(Boolean))];
const label = input('label') || 'check';

if (commands.length === 0) {
  emit({ ran: false, passed: true, log: '' });
} else {
  const dir = join(process.env.ARTIFACTS_DIR ?? '', 'checks');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${label}-${Date.now()}.log`);
  const deadline = Date.now() + TIMEOUT_MS;
  let output = '';
  let passed = true;
  for (const command of commands) {
    const result = spawnSync('bash', ['-lc', command], { encoding: 'utf8', timeout: Math.max(deadline - Date.now(), 1), maxBuffer: 256 * 1024 * 1024 });
    output += `$ ${command}\n${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}\n`;
    // A command killed at the deadline can still exit 0 from its own signal handler.
    if (result.error || result.status !== 0) {
      passed = false;
      break;
    }
  }
  writeFileSync(log, output);
  emit({ ran: true, passed, log });
}
