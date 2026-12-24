// Runs a pack script the way a `script:` node does: Bun with the archon:script preload, inputs as
// INPUTS_* environment variables, in a scratch artifacts directory.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';

export const PACK = resolve(import.meta.dir, '..', 'workflows');
export const CONTINUE = resolve(PACK, '..', 'skills', '_shared', 'continue-run.ts');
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

/** A home whose login profile puts a folder of its own first on PATH. */
export function profileHome(): string {
  const home = scratch();
  for (const file of ['.profile', '.bash_profile']) writeFileSync(join(home, file), 'PATH="/from-profile:$PATH"\n');
  return home;
}

/** Writes a node-outcome listing as the engine would, and returns its path. */
export function outcomes(dir: string, nodes: unknown[]): string {
  const file = join(dir, 'node-outcomes.json');
  writeJson(file, { run_id: 'run-1', first_failed_node: null, nodes });
  return file;
}

type Schema = { type?: string | string[]; enum?: unknown[]; properties?: Record<string, Schema>; required?: string[]; additionalProperties?: boolean; items?: Schema };
type Node = { script?: string; output_format?: Schema; nodes?: Node[]; loop_group?: { nodes?: Node[] } };

/** Where a value breaks a schema, in the part of JSON Schema the workflows use. */
function breaches(value: unknown, schema: Schema, at = 'the output'): string[] {
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) && [schema.type].flat().includes('integer') ? 'integer' : typeof value;
  if (schema.type && ![schema.type].flat().includes(type)) return [`${at} is ${type}, not ${schema.type}`];
  if (schema.enum && !schema.enum.includes(value)) return [`${at} is ${JSON.stringify(value)}, not one of its values`];
  if (Array.isArray(value)) return schema.items ? value.flatMap((each, i) => breaches(each, schema.items as Schema, `${at}[${i}]`)) : [];
  if (typeof value !== 'object' || value === null) return [];
  const { properties = {}, required = [], additionalProperties } = schema;
  return [
    ...required.filter(key => !(key in value)).map(key => `${at} has no ${key}`),
    ...Object.entries(value).flatMap(([key, each]) => (properties[key] ? breaches(each, properties[key], `${at}.${key}`) : additionalProperties === false ? [`${at} has ${key}, which is not declared`] : [])),
  ];
}
/** Archon stops a run whose script answers anything but what its node declares, so a test does too. */
function checkOutput(script: string, output: unknown) {
  const folder = script.startsWith('.shared/') ? '*' : script.split('/')[0];
  const all = (nodes: Node[] = []): Node[] => nodes.flatMap(node => [node, ...all(node.nodes), ...all(node.loop_group?.nodes)]);
  for (const file of new Bun.Glob(`${folder}/*.yaml`).scanSync(PACK)) {
    const { nodes } = Bun.YAML.parse(readFileSync(join(PACK, file), 'utf8')) as { nodes?: Node[] };
    for (const node of all(nodes)) {
      const wrong = node.script === basename(script, '.ts') && node.output_format ? breaches(output, node.output_format) : [];
      if (wrong.length) throw new Error(`${script} does not answer what ${file} declares: ${wrong.join('; ')}`);
    }
  }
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
  if (result.status === 0) checkOutput(script, output);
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
 * a session at EW_QA_AUTH, or fails when QA_FAIL_SIGN_IN is set, only the first time when that is
 * `once`; a test that contains `COLD` fails on its first run only; a run of recorded tests writes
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
  const tried = fs.existsSync('sign-in.tried');
  fs.writeFileSync('sign-in.tried', '');
  if (process.env.QA_FAIL_SIGN_IN && !(tried && process.env.QA_FAIL_SIGN_IN === 'once')) {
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
  const body = fs.readFileSync(file, 'utf8');
  const failed = body.includes('FAIL') || (body.includes('COLD') && !fs.existsSync(file + '.tried'));
  fs.writeFileSync(file + '.tried', '');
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

/**
 * Puts a stand-in for GitHub's CLI into `bin`. Its pull requests are in `state`, a JSON file, as
 * GitHub would give them; a head commit is the one the branch has in the bare repository `origin`.
 * Every call that changes something is appended to `<state>.log`.
 */
export function fakeGitHub(bin: string, state: string, origin: string) {
  mkdirSync(bin, { recursive: true });
  writeJson(state, { prs: [] });
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env bun
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const state = ${JSON.stringify(state)};
const github = JSON.parse(readFileSync(state, 'utf8'));
const args = process.argv.slice(2);
const flag = name => args[args.indexOf(name) + 1];
const head = pr => execFileSync('git', ['-C', ${JSON.stringify(origin)}, 'rev-parse', 'refs/heads/' + pr.head], { encoding: 'utf8' }).trim();
const save = () => { writeFileSync(state, JSON.stringify(github)); appendFileSync(state + '.log', args.join(' ') + '\\n'); };
const at = url => github.prs.find(pr => pr.url === url);
const [area, action, url] = args;
if (area === 'pr' && action === 'list') {
  console.log(JSON.stringify(github.prs.filter(pr => pr.head === flag('--head')).map(pr => ({ url: pr.url, number: pr.number, title: pr.title, baseRefName: pr.base, headRefOid: head(pr), isDraft: pr.draft, isCrossRepository: false }))));
} else if (area === 'pr' && action === 'ready') {
  at(url).draft = args.includes('--undo');
  save();
} else if (area === 'pr' && action === 'view') {
  const pr = at(url);
  if (args.includes('.body')) console.log(pr.body);
  else if (args.includes('.isDraft')) console.log(pr.draft);
  else console.log(JSON.stringify({ headRefOid: head(pr), mergeable: pr.mergeable ?? 'MERGEABLE', statusCheckRollup: pr.checks ?? [] }));
} else if (area === 'pr' && action === 'edit') {
  if (args.includes('--body-file')) at(url).body = readFileSync(flag('--body-file'), 'utf8');
  save();
} else if (area === 'api' && action === 'user') {
  console.log('runner');
} else if (area === 'api' && action === 'graphql') {
  const number = Number(args.find(arg => arg.startsWith('number=')).slice(7));
  const pr = github.prs.find(each => each.number === number);
  if (pr.silent) process.exit(1);
  console.log(JSON.stringify({ data: { repository: { pullRequest: { reviewThreads: { nodes: pr.threads ?? [] }, reviews: { nodes: pr.reviews ?? [] }, comments: { nodes: pr.comments ?? [] }, reviewRequests: { nodes: [] } } } } }));
} else {
  console.error('fake gh does not know: ' + args.join(' '));
  process.exit(1);
}
`, { mode: 0o755 });
}

/**
 * Archon for continue-run.ts: the runs are in `$FAKE_RUNS`, a file it changes. Like the real one it
 * cancels only a run some process works on (`dead` has none), and `abandon` is not there at all.
 */
export const FAKE_ARCHON = `#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.env.FAKE_RUNS;
const runs = JSON.parse(readFileSync(file, 'utf8'));
const [, action, id] = process.argv.slice(2);
const set = change => { Object.assign(runs[id], change); writeFileSync(file, JSON.stringify(runs)); };
if (action === 'get') console.log(JSON.stringify(runs[id]));
else if (action === 'runs') console.log(JSON.stringify({ item: { key: 'PDF-7' }, runs: [] }));
else if (action === 'wait') console.log(JSON.stringify(runs[id].asks ? { attention: { occurrence: runs[id].asks } } : {}));
else if (action === 'cancel' && runs[id].status === 'running' && !runs[id].dead) set({ status: 'cancelled' });
else if (action === 'respond' && process.argv[5] === 'continue' && process.argv[7] === runs[id].asks) set({ status: 'running' });
else if (action === 'resume' && !runs[id].asks) set({ status: 'running', dead: false });
else if (action === 'run') { writeFileSync(file + '.started', JSON.stringify(process.argv.slice(2))); console.log('{}'); }
else process.exit(1);
`;
