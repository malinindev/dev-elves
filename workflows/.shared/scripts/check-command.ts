// Runs the project's own check commands (no LLM) and reports pass or fail.
// `fallback` runs when `command` is empty; `first`, when set and different, runs before it and
// must pass too. With none, the project configured no command: the step passes and says it did
// not run.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const TIMEOUT_MS = 45 * 60_000;
const main = input('command').trim() || input('fallback').trim();
const first = input('first').trim();
const command = first && first !== main ? [first, main].filter(Boolean).map(c => `( ${c} )`).join(' && ') : main;
const label = input('label') || 'check';

if (!command) {
  emit({ ran: false, passed: true, log: '' });
} else {
  const dir = join(process.env.ARTIFACTS_DIR ?? '', 'checks');
  mkdirSync(dir, { recursive: true });
  const log = join(dir, `${label}-${Date.now()}.log`);
  const result = spawnSync('bash', ['-lc', command], { encoding: 'utf8', timeout: TIMEOUT_MS, maxBuffer: 256 * 1024 * 1024 });
  const output = `$ ${command}\n${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`;
  writeFileSync(log, output);
  emit({ ran: true, passed: result.status === 0, log });
}
