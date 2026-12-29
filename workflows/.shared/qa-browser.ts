// The browser of a QA tester: Playwright's MCP server, started by Claude Code from the lane's MCP
// config. Its own options do most of the work: the limits, the files it may open, and a page of ours
// (`--init-page`) that signs the account in whenever the browser starts, before the tester sees it.
import { type ChildProcess, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { awaitApps, laneCount, laneDir, lastSettings, mcpFile, QA_DIR, qaUsers, redactor, RUNTIME_DIR, secretNames, type Settings, startApps, stopApp, timeoutCommand } from './qa-app.ts';
import { SLOW_DATA_MS, SLOW_POLL_MS, slowFile } from './qa-tools.ts';
import { paced } from './pace.ts';

/** The folder of the `playwright` package the testers' browser comes with, or '' when it is not installed. */
export function playwrightDir(): string {
  const server = Bun.which('playwright-mcp');
  if (!server) return '';
  const own = dirname(realpathSync(server));
  return [join(own, 'node_modules', 'playwright'), join(own, '..', '..', 'playwright')].find(existsSync) ?? '';
}

/** The viewport and the video of each device a tester works on; a phone is Playwright's own description of it. */
export const DEVICES: Record<string, { args: string[]; video: { width: number; height: number } }> = {
  desktop: { args: ['--viewport-size', '1280x720'], video: { width: 1280, height: 720 } },
  mobile: { args: ['--device', 'Pixel 7'], video: { width: 412, height: 838 } },
};
/** The limit of one call, kept by Claude Code: above a sign-in with the page load (50 s) after it. */
const CALL_MS = 90_000;
/** The limit of the first sign-in, on an app that may still be building its pages. */
const FIRST_SIGN_IN_MS = 180_000;
/**
 * A browser with no completed call for this long is closed, and the next call starts it again: the
 * only way out of a page that hangs. Above the longest call and what a tester thinks between two.
 */
const IDLE_MS = 150_000;
/** With a second user each browser waits while the tester is in the other one. */
const IDLE_OF_TWO_MS = 300_000;

const signInLog = (lane: number, second: boolean) => join(RUNTIME_DIR(), `sign-in-${lane}${second ? '-second' : ''}.log`);

/**
 * Writes the page's code, run for each new tab: once per browser it signs in with qa_login_test in a
 * context of its own and hands over the session, so the tester sees no part of it, and it watches
 * for the slow network. The secrets are in the environment of the browser's server alone. What went
 * wrong goes to the pack's log, not to the tester.
 */
function writeInitPage(login: string, url: string): string {
  const file = join(RUNTIME_DIR(), 'init-page.cjs');
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  const body = new Bun.Transpiler({ loader: 'ts' }).transformSync(`export default async ({ page }) => {\n${login}\n};`).replace('export default', 'const signIn =');
  writeFileSync(file, `const { appendFileSync, existsSync } = require('node:fs');
const { devices, expect } = require(${JSON.stringify(join(playwrightDir(), 'test.js'))});
${body}
const session = async browser => {
  const context = await browser.newContext({ ...devices['Desktop Chrome'], baseURL: ${JSON.stringify(url)} });
  context.setDefaultTimeout(10000);
  context.setDefaultNavigationTimeout(30000);
  try {
    await signIn({ page: await context.newPage() });
    return await context.storageState({ indexedDB: true });
  } finally {
    await context.close();
  }
};
const slow = async route => {
  if (['fetch', 'xhr'].includes(route.request().resourceType())) await new Promise(resolve => setTimeout(resolve, ${SLOW_DATA_MS}));
  await route.fallback();
};
const watchNetwork = context => {
  let on = false;
  const timer = setInterval(() => {
    if (existsSync(process.env.EW_QA_SLOW) === on) return;
    on = !on;
    (on ? context.route('**/*', slow) : context.unroute('**/*', slow)).catch(() => clearInterval(timer));
  }, ${SLOW_POLL_MS});
  context.on('close', () => clearInterval(timer));
};
const ready = new WeakMap();
const prepare = async context => {
  ${login.trim() ? `await context.setStorageState(await session(context.browser()).catch(error => {
    appendFileSync(process.env.EW_QA_SIGN_IN_LOG, String(error && error.stack || error) + '\\n');
    throw new Error('The test account could not sign in.');
  }));` : ''}
  watchNetwork(context);
};
exports.default = async ({ page }) => {
  const context = page.context();
  if (!ready.has(context)) ready.set(context, prepare(context));
  await ready.get(context).catch(error => { ready.delete(context); throw error; });
};
`);
  return file;
}

export type Server = { type?: 'stdio'; command: string; args: string[]; env?: Record<string, string>; timeout?: number };
export type Tester = { lane: number; device: string; second?: boolean; user?: string; ofTwo?: boolean; minutes: number };

/**
 * A tester's browser, in QA's folder `dir`, the only one it opens files from. After `minutes` it ends
 * and does not start again: the session is over. `secret` gives the value of a sign-in secret.
 */
export function testerBrowser(settings: Settings, app: string, { lane, device, second = false, user = '', ofTwo = false, minutes }: Tester, secret: (name: string) => string, dir = QA_DIR()): Server {
  const folder = laneDir(lane, dir);
  const until = Math.floor(Date.now() / 1000 + minutes * 60);
  const names = secretNames(settings.login);
  return {
    command: 'sh',
    args: ['-c', 'cd "$1" && left=$(($2 - $(date +%s))) && [ "$left" -gt 0 ] || { echo "the time of this session is over" >&2; exit 1; }; limit=$3; shift 3; exec "$limit" --foreground --kill-after=10 "$left" playwright-mcp "$@"',
      'sh', dir, String(until), timeoutCommand(),
      '--headless', '--isolated', '--ignore-roots', '--caps', 'vision,devtools', ...(DEVICES[device] ?? DEVICES.desktop as { args: string[] }).args,
      '--grant-permissions', 'clipboard-read,clipboard-write', '--timeout-action', '10000', '--timeout-navigation', '50000',
      '--idle-timeout', String(ofTwo ? IDLE_OF_TWO_MS : IDLE_MS),
      '--output-dir', join(folder, second ? 'out-second' : 'out'), '--init-page', writeInitPage(settings.login, app)],
    env: {
      ...Object.fromEntries(names.map(name => [name, secret(name)])),
      EW_QA_USER: user,
      EW_QA_SLOW: slowFile(folder, second),
      EW_QA_SIGN_IN_LOG: signInLog(lane, second),
    },
    timeout: CALL_MS,
  };
}

/** A session has 15 minutes per check. */
const sessionMinutes = (checks: number) => (paced('EW_QA_SCENARIO_MS', 15 * 60_000) * checks) / 60_000;

/** Writes the MCP config of a lane's next tester: its browser on this device, the second user's when the lane has one, and the pack's own tools. */
export function writeTesterConfig(lane: number, device: string, checks: number, tools: string) {
  const { settings, url } = lastSettings();
  const users = qaUsers(settings.users);
  const [first = '', other] = typeof users === 'string' ? [] : (users[lane - 1] ?? []);
  const folder = laneDir(lane);
  for (const second of [false, true]) rmSync(slowFile(folder, second), { force: true });
  // Archon fills in `${NAME}` when it starts the tester: no secret is written to the disk.
  const browser = (user: string, second: boolean) => testerBrowser(settings, url, { lane, device, second, user, ofTwo: Boolean(other), minutes: sessionMinutes(checks) }, name => `\${${name}}`);
  writeFileSync(mcpFile(lane), JSON.stringify({
    mcpServers: {
      playwright: browser(first, false),
      ...(settings.login.trim() && other && { second_user: browser(other, true) }),
      // Not process.execPath: a script step runs on the Bun inside Archon, and that path is Archon's.
      qa_tools: { command: 'bun', args: ['--no-env-file', '--config=/dev/null', tools, QA_DIR(), folder] },
    },
  }));
}

type Reply = { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };
export type Browser = { tool: (name: string, args?: object) => Promise<string>; close: () => void };

/** Starts a tester's browser and speaks to it as Claude Code does; `limit` is that of one call. */
export async function openBrowser({ command, args, env }: Server, limit = CALL_MS): Promise<Browser> {
  const server: ChildProcess = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...env } });
  const waiting = new Map<number, (reply: Reply) => void>();
  let [buffer, id] = ['', 0];
  server.stdin?.on('error', () => undefined);
  server.stdout?.setEncoding('utf8');
  server.stdout?.on('data', (chunk: string) => {
    const lines = (buffer + chunk).split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines.filter(Boolean)) {
      const message = JSON.parse(line) as { id?: number } & Reply;
      if (message.id !== undefined) waiting.get(message.id)?.(message);
    }
  });
  const stopped = new Promise<Reply>(resolve => {
    server.on('exit', code => resolve({ error: { message: `the browser's server exited (${code})` } }));
    server.on('error', error => resolve({ error: { message: `the browser's server did not start: ${error.message}` } }));
  });
  const send = (message: object) => server.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const request = (method: string, params: object) => {
    const own = ++id;
    const reply = new Promise<Reply>(resolve => waiting.set(own, resolve));
    const late = new Promise<Reply>(resolve => setTimeout(() => resolve({ error: { message: `no answer in ${limit / 1000} s` } }), limit).unref());
    send({ id: own, method, params });
    return Promise.race([reply, stopped, late]);
  };
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'dev-elves', version: '1' } });
  send({ method: 'notifications/initialized' });
  return {
    tool: async (name, args = {}) => {
      const reply = await request('tools/call', { name, arguments: args });
      const text = (reply.result?.content ?? []).map(part => part.text ?? '').join('\n');
      if (reply.error || reply.result?.isError) throw new Error(`${name}: ${(reply.error?.message ?? text).trim().slice(0, 800)}`);
      return text;
    },
    close: () => server.kill('SIGTERM'),
  };
}

/**
 * Opens the app once in the browser of each account, so an account that cannot sign in is known
 * before a tester starts. Tried twice: the first page of an app just started may still be built.
 * Returns why one could not, or ''.
 */
export async function signInProblem(settings: Settings, url: string, dir = QA_DIR()): Promise<string> {
  const users = qaUsers(settings.users);
  if (typeof users === 'string') return users;
  if (!settings.login.trim()) return '';
  const lanes = Array.from({ length: laneCount(settings.login, users) }, (_, index) => users[index] ?? ['']);
  const attempt = async (lane: number, second: boolean, user: string) => {
    let browser: Browser | undefined;
    try {
      browser = await openBrowser(testerBrowser(settings, url, { lane, device: 'desktop', second, user, minutes: 5 }, name => process.env[name] ?? '', dir), FIRST_SIGN_IN_MS);
      await browser.tool('browser_navigate', { url });
      return '';
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    } finally {
      browser?.close();
    }
  };
  const problem = async (lane: number, second: boolean, user: string) => {
    const log = signInLog(lane, second);
    rmSync(log, { force: true });
    if (!(await attempt(lane, second, user))) return '';
    const failed = await attempt(lane, second, user);
    if (!failed) return '';
    const said = redactor(settings.login)(existsSync(log) ? readFileSync(log, 'utf8') : failed).replace(/\u001b\[[0-9;]*m/g, '');
    return `qa_login_test did not sign in${user ? ` ${second ? 'the second' : 'the first'} user of line ${lane} of qa_users` : ''}, tried twice. Its log ends with:\n${user ? `${user}: ` : ''}${said.trim().slice(-3000)}`;
  };
  const accounts = lanes.flatMap((line, index) => line.map((user, at) => () => problem(index + 1, at > 0, user)));
  // The first alone: it warms the app up for the others.
  const first = (await accounts[0]?.()) ?? '';
  return first || (await Promise.all(accounts.slice(1).map(check => check()))).find(Boolean) || '';
}

/**
 * Starts the apps of this QA again, on their ports and after the seed, and tries the accounts again.
 * Run between the testers' sessions, never during one. Returns why it failed, or ''; `signedOut`: the
 * apps started, and the accounts could not sign in.
 */
export async function restartApps(deadline: number): Promise<{ error: string; signedOut: boolean }> {
  const { settings, url } = lastSettings();
  const started = (await startApps(settings)) ?? (await awaitApps(deadline));
  if ('problem' in started) return { error: started.error, signedOut: false };
  const error = await signInProblem(settings, url);
  if (error) stopApp();
  return { error, signedOut: Boolean(error) };
}
