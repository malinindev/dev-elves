// Runs one of the project's own check commands (no LLM) and reports pass or fail.
// `fallback` runs when `command` is empty. With neither, the project configured no command: the
// step passes and says it did not run.
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const TIMEOUT_MS = 45 * 60_000;
const command = input('command').trim() || input('fallback').trim();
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
