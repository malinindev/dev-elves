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
if (process.argv[2] === 'run-test-mcp-server') {
  // The test MCP server: it asks its client for the workspace and, as the real one does, takes a
  // file only from inside it.
  let root = '';
  let uploaded = 0;
  const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
  const text = (id, value, isError = false) => send({ id, result: { content: [{ type: 'text', text: value }], isError } });
  const inside = file => { const real = fs.realpathSync(file); return real === root || real.startsWith(root + path.sep); };
  let buffer = '';
  process.stdin.on('data', chunk => {
    buffer += chunk;
    for (let end = buffer.indexOf('\\n'); end >= 0; end = buffer.indexOf('\\n')) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.id === 'roots') root = fs.realpathSync(new URL(message.result.roots[0].uri).pathname);
      else if (message.method === 'initialize') { send({ id: message.id, result: { capabilities: {} } }); send({ id: 'roots', method: 'roots/list' }); }
      // As the real one, it lists tools it does not run, and runs code it is given.
      else if (message.method === 'tools/list') send({ id: message.id, result: { tools: ['browser_click', 'browser_reload', 'browser_check', 'browser_mouse_down', 'browser_wait_for', 'browser_run_code_unsafe'].map(name => ({ name, inputSchema: { type: 'object' } })) } });
      else if (message.method === 'tools/call') {
        const { name, arguments: args } = message.params;
        // As the real one, its code tool needs the intent other tools' schemas may leave out.
        if (name === 'browser_run_code_unsafe') text(message.id, typeof args.intent === 'string' ? 'ran ' + args.code : 'Error: intent: Invalid input: expected string', typeof args.intent !== 'string');
        else if (name === 'browser_wait_for') text(message.id, 'waited ' + JSON.stringify(args));
        else if (name === 'browser_reload' || name === 'browser_check') text(message.id, 'Error: Tool "' + name + '" not found', true);
        else if (name === 'browser_file_upload') {
          const denied = process.env.EW_FAKE_DENY_UPLOAD ? args.paths[0] : args.paths.find(file => !inside(file));
          if (denied) text(message.id, 'Error: File access denied: ' + denied + ' is outside allowed roots. Allowed roots: ' + root + '/.playwright-mcp, ' + root, true);
          else { uploaded = args.paths.length; text(message.id, 'uploaded'); }
        } else if (name === 'browser_evaluate') text(message.id, '### Result\\n' + (args.function.includes('createElement') ? 'undefined' : uploaded));
        // As the real one: the seed and every test are inside the workspace, a test inside the test folder.
        else if (name === 'generator_setup_page') {
          const seed = path.resolve(root, args.seedFile);
          if (fs.existsSync(seed)) text(message.id, '### Paused at end of test. ready for interaction');
          else text(message.id, 'Error: seed file not found: ' + args.seedFile, true);
        } else if (name === 'generator_write_test') {
          const file = path.resolve(root, args.fileName);
          const tests = path.join(process.cwd(), 'tests');
          if (!path.isAbsolute(args.fileName) && file.startsWith(root + path.sep) && file.startsWith(tests + path.sep)) {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, args.code);
            text(message.id, '### Result\\nTest written to ' + args.fileName);
          } else text(message.id, 'Error: Test file did not match any of the test dirs: ' + path.relative(root, tests), true);
        }
        // A call that never ends, as an action on what never becomes clickable did with no action limit.
        else if (name === 'browser_click' && args.target === 'hang') continue;
        else if (name === 'browser_click') text(message.id, 'clicked by ' + process.pid);
        else text(message.id, 'done');
      }
    }
  });
  return;
}
const out = path.resolve(process.env.EW_QA_OUT);
fs.mkdirSync(out, { recursive: true });
if (process.argv[4] === 'sign-in.config.mjs') {
  // The sign-in: it sees the secrets, and saves the session where EW_QA_AUTH says.
  if (process.env.QA_FAIL_SIGN_IN) {
    console.log('the sign-in page rejected ' + process.env.QA_EMAIL + ' with ' + process.env.QA_PASSWORD);
    process.exit(1);
  }
  // The account of qa_users it signs in, when there is one.
  const user = process.env.EW_QA_USER;
  fs.writeFileSync(process.env.EW_QA_AUTH, JSON.stringify({ cookies: [{ name: 'session', value: String(user || process.env.QA_EMAIL) }], origins: [] }));
  fs.appendFileSync('runs.log', 'sign-in' + (user ? ' ' + user : '') + '\\n');
  process.exit(0);
}
// What a recorded test sees: the saved session, and never a sign-in secret.
fs.writeFileSync('test-env.json', JSON.stringify({ auth: process.env.EW_QA_AUTH ?? null, second: process.env.EW_QA_AUTH_SECOND ?? null, email: process.env.QA_EMAIL ?? null }));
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
// Runs may go side by side, one per lane: each keeps the session it had in its own output.
fs.writeFileSync(path.join(out, 'test-env.json'), JSON.stringify({ auth: process.env.EW_QA_AUTH ?? null }));
fs.appendFileSync('runs.log', (process.env.EW_QA_VIDEO === 'on' ? 'video: ' : '') + files.join(' ') + '\\n');
`);
}
