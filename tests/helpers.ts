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
 * Puts stand-ins for the tools the check of a machine calls into `bin`: logged in, with the pack's
 * Claude Code plugins, Compound Engineering off as setup.sh leaves it. `broken` names tools that fail instead.
 */
export function fakeTools(bin: string, broken: string[] = []) {
  mkdirSync(bin, { recursive: true });
  const plugins = JSON.stringify([{ id: 'compound-engineering@dev-elves', enabled: false }, { id: 'revmux@dev-elves', enabled: true }]);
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

/** CI installs process-compose, which starts the apps; a machine without it leaves the tests that start apps out. */
export const canStartApps = Boolean(Bun.which('process-compose'));
if (process.env.CI && !canStartApps) throw new Error('CI must have process-compose (toolchain/setup.sh qa-tools)');

/**
 * Puts stand-ins for the tester's tools into `bin`. `playwright-mcp` is an MCP server that opens no
 * browser: it answers each tool as the real one does, reads files only from the folder it runs in,
 * and writes a file for a video. With a sign-in in its page's code, its first page signs in: the
 * account goes to `sign-ins.log` beside the log of failures, or, when QA_FAIL_SIGN_IN is set (only
 * the first time when that is `once`), the failure to that log. `ffmpeg` copies the recording and
 * writes its arguments beside the copy.
 */
export function fakePlaywright(bin: string) {
  mkdirSync(join(bin, 'node_modules', 'playwright'), { recursive: true });
  writeFileSync(join(bin, 'ffmpeg'), '#!/bin/sh\nwhile [ "$1" != -i ]; do shift; done\nraw=$2; all="$*"\nwhile [ $# -gt 1 ]; do shift; done\ncp "$raw" "$1" && printf %s "$all" > "$1.args"\n', { mode: 0o755 });
  writeFileSync(join(bin, 'playwright-mcp'), `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const root = fs.realpathSync('.');
const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
const text = (id, value, isError = false) => send({ id, result: { content: [{ type: 'text', text: value }], isError } });
const taken = (id, files, done) => {
  const denied = files.find(file => process.env.EW_FAKE_DENY_UPLOAD || !fs.realpathSync(file).startsWith(root + path.sep));
  if (denied) text(id, 'Error: File access denied: ' + denied + ' is outside allowed roots. Allowed roots: ' + root, true);
  else text(id, done);
};
const { EW_QA_SIGN_IN_LOG: log = '', EW_QA_USER: user, QA_FAIL_SIGN_IN: fails, QA_EMAIL: email, QA_PASSWORD: password } = process.env;
let signedIn = !fs.readFileSync(process.argv[process.argv.indexOf('--init-page') + 1], 'utf8').includes('setStorageState');
const signIn = () => {
  if (fails && !(fails === 'once' && fs.existsSync(log))) {
    fs.appendFileSync(log, 'the sign-in page rejected ' + email + ' with ' + password + '\\n');
    return false;
  }
  fs.appendFileSync(path.join(path.dirname(log), 'sign-ins.log'), 'sign-in' + (user ? ' ' + user : '') + '\\n');
  return true;
};
const run = (id, name, args) => {
  if (name === 'browser_navigate' && !signedIn && !(signedIn = signIn())) text(id, 'Error: The test account could not sign in.', true);
  else if (name === 'browser_file_upload') taken(id, args.paths, 'uploaded');
  else if (name === 'browser_drop') taken(id, args.paths, 'dropped');
  else if (name === 'browser_start_video') { fs.writeFileSync(args.filename, 'video ' + JSON.stringify(args)); text(id, 'recording'); }
  else text(id, 'done');
};
require('readline').createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') send({ id: message.id, result: { capabilities: {} } });
  else if (message.method === 'tools/call') run(message.id, message.params.name, message.params.arguments);
}).on('close', () => process.exit(0));
`, { mode: 0o755 });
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
  // An attached file the body names is uploaded and named by its new address.
  for (const [i, file] of args.entries()) if (args[i - 1] === '--attach') at(url).body = at(url).body.replaceAll('](' + file + ')', '](https://uploads.example/' + file.split('/').at(-1) + ')');
  save();
} else if (area === 'pr' && action === 'comment') {
  at(url).report = readFileSync(flag('--body-file'), 'utf8');
  save();
} else if (area === 'auth') {
  process.exit(github.signedOut ? (console.error('The token in keyring is invalid.'), 1) : 0);
} else if (area === 'api' && action === 'user') {
  console.log('runner');
} else if (area === 'api' && action === 'graphql') {
  const number = Number(args.find(arg => arg.startsWith('number=')).slice(7));
  const pr = github.prs.find(each => each.number === number);
  if (pr.silent) process.exit(1);
  // A page for each of the lists, as \`--paginate --slurp\` gives them.
  const query = args.find(arg => arg.startsWith('query='));
  const lists = { reviewThreads: pr.threads, reviews: pr.reviews, comments: pr.comments };
  const asked = Object.keys(lists).find(name => query.includes(name + '(first: 100'));
  console.log(JSON.stringify([{ data: { repository: { pullRequest: { [asked]: { nodes: lists[asked] ?? [] }, reviewRequests: { nodes: [] } } } } }]));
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
const args = process.argv.slice(2);
const action = args[1];
const flag = name => args[args.indexOf(name) + 1];
const [ref, asked] = (args.includes('--ref') ? flag('--ref') : '').split(':');
const id = ref || (args.includes('--run') ? flag('--run') : args[2]);
const set = change => { Object.assign(runs[id], change); writeFileSync(file, JSON.stringify(runs)); };
if (action === 'get') console.log(JSON.stringify(runs[id]));
else if (action === 'runs') console.log(JSON.stringify({ item: { key: 'PDF-7' }, runs: [] }));
else if (action === 'status') console.log(JSON.stringify({ runs: Object.values(runs).filter(run => ['running', 'paused'].includes(run.status)).map(run => ({ ...run, working_path: run.leave_behind.worktree })) }));
else if (action === 'wait') console.log(JSON.stringify(runs[id].asks ? { attention: { occurrence: runs[id].asks } } : {}));
else if (action === 'cancel' && runs[id].status === 'running' && !runs[id].dead) set({ status: 'cancelled' });
else if (action === 'answer' && flag('--choose') === 'continue' && asked === runs[id].asks) set({ asks: undefined });
else if (action === 'resume' && !runs[id].asks) set({ status: 'running', dead: false });
else if (action === 'run') { writeFileSync(file + '.started', JSON.stringify(args)); console.log('{}'); }
else process.exit(1);
`;
