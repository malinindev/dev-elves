// Runs a pack script the way a `script:` node does: Bun with the archon:script preload, inputs as
// INPUTS_* environment variables, in a scratch artifacts directory.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const PACK = resolve(import.meta.dir, '..', 'workflows');
const PRELOAD = resolve(import.meta.dir, 'archon-script.preload.ts');

export function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ew-test-'));
  mkdirSync(join(dir, 'artifacts'), { recursive: true });
  return dir;
}

export function writeJson(path: string, value: unknown) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

/** Writes a node-outcome listing as the engine would, and returns its path. */
export function outcomes(dir: string, nodes: unknown[]): string {
  const file = join(dir, 'node-outcomes.json');
  writeJson(file, { run_id: 'run-1', first_failed_node: null, nodes });
  return file;
}

export function runScript(
  script: string,
  inputs: Record<string, string>,
  options: { artifacts: string; cwd?: string; env?: Record<string, string> },
): { status: number | null; output: Record<string, unknown> | null; stderr: string } {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    ARTIFACTS_DIR: options.artifacts,
    WORKFLOW_ID: 'run-1',
    PACK_DIR: PACK,
    ...options.env,
  };
  for (const [name, value] of Object.entries(inputs)) env[`INPUTS_${name.toUpperCase()}`] = value;
  const result = spawnSync('bun', ['--no-env-file', `--preload=${PRELOAD}`, resolve(PACK, script)], {
    cwd: options.cwd ?? options.artifacts,
    env,
    encoding: 'utf8',
  });
  let output: Record<string, unknown> | null = null;
  try {
    output = result.stdout.trim() ? (JSON.parse(result.stdout) as Record<string, unknown>) : null;
  } catch {
    output = null;
  }
  return { status: result.status, output, stderr: result.stderr };
}
