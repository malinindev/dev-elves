// Runs a pack script the way a `script:` node does: Bun with the archon:script preload, inputs as
// INPUTS_* environment variables, in a scratch artifacts directory.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const PACK = resolve(import.meta.dir, '..', 'workflows');
const PRELOAD = resolve(import.meta.dir, 'archon-script.preload.ts');

export function scratch(): string {
  // Inside the run's root, which tests/scratch-root.preload.ts removes at the end.
  const dir = mkdtempSync(join(process.env.EW_TEST_ROOT ?? tmpdir(), 'ew-test-'));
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

/**
 * Puts stand-ins for the tools a run's preflight calls into `bin`: logged in, with the pack's
 * Claude Code plugins. `broken` names tools that fail instead.
 */
export function fakeTools(bin: string, broken: string[] = []) {
  mkdirSync(bin, { recursive: true });
  const plugins = JSON.stringify([{ id: 'compound-engineering@engineering-workflows', enabled: true }, { id: 'revmux@engineering-workflows', enabled: true }]);
  const tools: Record<string, string> = {
    gh: 'exit 0',
    codex: 'exit 0',
    revmux: 'echo revmux v0.6.0',
    claude: `case "$1 $2" in "auth status") echo '{"loggedIn":true}';; "plugin list") echo '${plugins}';; esac`,
  };
  for (const [name, body] of Object.entries(tools)) {
    writeFileSync(join(bin, name), `#!/bin/sh\n${broken.includes(name) ? 'echo "not logged in" >&2; exit 1' : body}\n`, { mode: 0o755 });
  }
}

/**
 * Puts a stand-in for `playwright-mcp` into `bin`, with the Playwright package beside it that QA
 * looks for. Its test runner runs no browser: each test file passes unless it contains `FAIL`,
 * writes a video when video is on and a screenshot when it fails, reports as Playwright's JSON
 * reporter does, and appends the files it ran to `qa/runs.log`. A run of the sign-in config saves
 * a session at EW_QA_AUTH, or fails when QA_FAIL_SIGN_IN is set; a run of recorded tests writes
 * what it saw of the session and QA_EMAIL to `qa/test-env.json`.
 */
export function fakePlaywright(bin: string) {
  mkdirSync(join(bin, 'node_modules', 'playwright'), { recursive: true });
  writeFileSync(join(bin, 'playwright-mcp'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(bin, 'node_modules', 'playwright', 'cli.js'), `const fs = require('fs');
const path = require('path');
const out = path.resolve(process.env.EW_QA_OUT);
fs.mkdirSync(out, { recursive: true });
if (process.argv[4] === 'sign-in.config.mjs') {
  // The sign-in: it sees the secrets, and saves the session where EW_QA_AUTH says.
  if (process.env.QA_FAIL_SIGN_IN) {
    console.log('the sign-in page rejected ' + process.env.QA_EMAIL + ' with ' + process.env.QA_PASSWORD);
    process.exit(1);
  }
  fs.writeFileSync(process.env.EW_QA_AUTH, JSON.stringify({ cookies: [{ name: 'session', value: String(process.env.QA_EMAIL) }], origins: [] }));
  fs.appendFileSync('runs.log', 'sign-in\\n');
  process.exit(0);
}
// What a recorded test sees: the saved session, and never a sign-in secret.
fs.writeFileSync('test-env.json', JSON.stringify({ auth: process.env.EW_QA_AUTH ?? null, email: process.env.QA_EMAIL ?? null }));
const files = process.argv.slice(5);
const specs = files.map(file => {
  const failed = fs.readFileSync(file, 'utf8').includes('FAIL');
  // A folder per test, as Playwright's own output has.
  const name = file.replace(/\W/g, '-') + '/' + path.basename(file, '.spec.ts');
  fs.mkdirSync(path.join(out, path.dirname(name)), { recursive: true });
  const attachments = [];
  if (process.env.EW_QA_VIDEO === 'on') {
    fs.writeFileSync(path.join(out, name + '.webm'), 'video of ' + file);
    attachments.push({ name: 'video', path: path.join(out, name + '.webm') });
  }
  if (failed) {
    fs.writeFileSync(path.join(out, name + '.png'), 'screenshot of ' + file);
    attachments.push({ name: 'screenshot', path: path.join(out, name + '.png') });
  }
  const result = { status: failed ? 'failed' : 'passed', error: failed ? { message: 'Expected "36.67"\\nReceived "36.6"' } : undefined, attachments };
  return { file: file.replace(/^tests\\//, ''), tests: [{ projectName: file.startsWith('tests/mobile/') ? 'mobile' : 'desktop', results: [result] }] };
});
fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify({ suites: [{ specs }] }));
fs.appendFileSync('runs.log', (process.env.EW_QA_VIDEO === 'on' ? 'video: ' : '') + files.join(' ') + '\\n');
`);
}
