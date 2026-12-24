// The apps blind QA runs against and the Playwright project its tests live in, shared by the QA
// tester's start and stop steps and by the replays of its recorded tests. Each start runs the seed
// (qa_seed_command) and the apps again, so every run of the tests starts from a known state; the
// apps keep the ports of the first start, since the recorded tests name their URLs.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export type App = { name: string; paths: string[]; start: string; ready: string };
export type Running = { name: string; url: string; ready?: string };
/**
 * The QA settings a start needs; `login` is qa_login_test, whose secrets never reach a log or a
 * test, and `users` is qa_users, the accounts it signs in, a line per tester working at once.
 */
export type Settings = { apps: string; command: string; ready_path: string; seed: string; base: string; login: string; users: string };
/** The saved browser sessions: the first user's, and the second user's ('' when there is none). */
export type Sessions = { auth: string; second: string };

/**
 * Testers working at once, each in a lane of its own: its accounts (a line of qa_users), its
 * browser and its tool's MCP config.
 */
export const MAX_LANES = 3;
/** A lane's tester MCP config, written into the checkout because Archon reads `mcp:` from there. */
export const mcpFile = (lane: number) => `.ew-qa-mcp-${lane}.json`;
/** The tester's recorded tests, their config and results: `qa/` of the run's artifacts. */
export const QA_DIR = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa');
/** The text files the scenarios add, `[{ scenario, name, content }]`, as the plan gives them. */
export const SCENARIO_FILES = 'qa/scenario-files.json';
/** What QA runs on rather than reports: the apps' logs and ports, the seed's log. */
export const RUNTIME_DIR = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa-runtime');
/**
 * The process groups of the apps the last start in this checkout began, a line `<pid> <start
 * time>` each. In the checkout, hidden from git, and not in the run's artifacts: the next start in
 * the checkout, of any run, stops first what an earlier one left running.
 */
const APPS_RECORD_DIR = () => join(process.cwd(), '.ew-qa-apps');
const PIDS_FILE = () => join(APPS_RECORD_DIR(), 'app.pids');
/** How long a stop waits for the apps to end, emulators saving their data included, before it kills them. */
const STOP_GRACE_MS = 30_000;
/** The URL of each app, kept from the first start: `[{ name, url }]`. Not in qa/, which a continued run takes over. */
const APPS_FILE = () => join(RUNTIME_DIR(), 'apps.json');
/** The same of the run this one goes on from (take-over.ts): its ports are kept, which apps to start is chosen anew. */
export const EARLIER_APPS = 'earlier-apps.json';
const READY_TIMEOUT_MS = 5 * 60_000;
/** The settings of the QA start, kept so a restart of the apps between testers starts the same ones. */
const SETTINGS_FILE = () => join(RUNTIME_DIR(), 'settings.json');

/** The Playwright package `@playwright/mcp` brings, whose test runner and test MCP server QA uses; '' when absent. */
export function playwrightDir(): string {
  const mcp = Bun.which('playwright-mcp');
  if (!mcp) return '';
  const root = dirname(realpathSync(mcp));
  return [join(root, 'node_modules', 'playwright'), join(root, '..', '..', 'playwright')].find(dir => existsSync(join(dir, 'cli.js'))) ?? '';
}

/** The configured apps, or a message saying what is wrong with qa_apps. */
export function configuredApps(settings: Settings): App[] | string {
  const list = settings.apps.trim();
  if (!list) {
    const start = settings.command.trim();
    return start ? [{ name: 'app', paths: [], start, ready: settings.ready_path || '/' }] : [];
  }
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(list);
  } catch (error) {
    return `qa_apps is not valid YAML: ${(error as Error).message}`;
  }
  const valid = (a: Record<string, unknown>) =>
    typeof a.name === 'string' && typeof a.start === 'string' && Array.isArray(a.paths) && a.paths.every(p => typeof p === 'string');
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(a => a && typeof a === 'object' && valid(a))) {
    return 'qa_apps must be a list of {name, paths, start, ready}';
  }
  return (parsed as Record<string, unknown>[]).map(a => ({
    name: a.name as string,
    paths: a.paths as string[],
    start: a.start as string,
    ready: typeof a.ready === 'string' ? a.ready : '/',
  }));
}

/** The apps this change needs: those whose paths it touches, or all of them when it touches none. */
function appsForChange(apps: App[], base: string): App[] {
  const changed = execFileSync('git', ['diff', '--name-only', base, 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const touched = apps.filter(app => app.paths.some(path => changed.some(file => file.startsWith(path))));
  return touched.length ? touched : apps;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/**
 * Runs a command that ends with the run, whose process ($1, Archon's) is the parent of every script
 * step: Archon leaves what a step started running, so a cancelled run's apps would hold their
 * ports. The watcher is in the app's process group, which a stop ends as a whole.
 */
const END_WITH_RUN = '(while kill -0 "$1" 2>/dev/null; do sleep 2; done; kill -TERM 0) & shift; exec "$@"';

async function startApp(app: App, port: number, guard: string, deadline: number, redact: (text: string) => string): Promise<{ url: string } | { error: string }> {
  const url = `http://localhost:${port}`;
  const logFile = join(RUNTIME_DIR(), `app-${app.name}.log`);
  const log = openSync(logFile, 'a');
  const child = spawn('bash', ['-c', END_WITH_RUN, 'bash', String(process.ppid), guard, '--kill-after=30s', '2h', 'bash', '-c', app.start], {
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, PORT: String(port) },
  });
  child.unref();
  // A command that failed (a port another program holds) is said at once, not after the wait.
  let failed = '';
  child.once('exit', (code, signal) => {
    if (code !== 0) failed = `exit ${code ?? signal}`;
  });
  mkdirSync(APPS_RECORD_DIR(), { recursive: true });
  writeFileSync(join(APPS_RECORD_DIR(), '.gitignore'), '*\n');
  appendFileSync(PIDS_FILE(), `${child.pid} ${startTime(child.pid ?? 0)}\n`);
  const ready = `${url}${app.ready}`;
  const until = Math.min(Date.now() + READY_TIMEOUT_MS, deadline);
  while (Date.now() < until) {
    if (failed) return { error: `${app.name} stopped (${failed}) before it answered at ${ready}. Its log ends with:\n${redact(readFileSync(logFile, 'utf8')).slice(-3000)}` };
    try {
      if ((await fetch(ready, { signal: AbortSignal.timeout(Math.max(1000, Math.min(10_000, until - Date.now()))) })).status < 500) return { url };
    } catch {
      await Bun.sleep(1000);
    }
  }
  return { error: `${app.name} did not answer at ${ready} within ${READY_TIMEOUT_MS / 1000}s. Its log ends with:\n${redact(readFileSync(logFile, 'utf8')).slice(-3000)}` };
}

export type Started = { apps: Running[] } | { problem: 'not-configured' | 'tool-missing' | 'app-failed' | 'environment'; error: string };

/**
 * Runs the seed and starts the apps, each in its own process group until its ready path answers,
 * on the ports of the first start. A failure stops what started and says whose it is.
 */
export async function startApps(settings: Settings, deadline: number, remember = true): Promise<Started> {
  const apps = configuredApps(settings);
  if (typeof apps === 'string') return { problem: 'not-configured', error: apps };
  if (apps.length === 0) return { problem: 'not-configured', error: 'Set qa_start_command, or qa_apps for several apps.' };
  const guard = Bun.which('timeout') ?? Bun.which('gtimeout');
  if (!guard) return { problem: 'tool-missing', error: 'timeout (GNU coreutils) is not installed on this machine: run toolchain/setup.sh' };
  stopApp();
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  mkdirSync(QA_DIR(), { recursive: true });
  const redact = redactor(settings.login);
  const seed = settings.seed.trim();
  if (seed) {
    const seeded = spawnSync(guard, ['--kill-after=30s', '5m', 'bash', '-c', seed], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const log = redact(`${seeded.stdout ?? ''}${seeded.stderr ?? ''}`);
    writeFileSync(join(RUNTIME_DIR(), 'seed.log'), log);
    if (seeded.status !== 0) return { problem: 'environment', error: `qa_seed_command failed (exit ${seeded.status ?? seeded.signal}). Its log ends with:\n${log.slice(-3000)}` };
  }
  const load = (file: string) => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Running[]) : []);
  const saved = load(APPS_FILE());
  const known = [...saved, ...load(join(RUNTIME_DIR(), EARLIER_APPS))];
  const chosen = saved.length ? apps.filter(app => saved.some(s => s.name === app.name)) : appsForChange(apps, settings.base);
  const running: Running[] = [];
  for (const app of chosen) {
    const kept = known.find(s => s.name === app.name);
    const port = kept ? Number(new URL(kept.url).port) : await freePort();
    const started = await startApp(app, port, guard, deadline, redact);
    if ('error' in started) {
      stopApp();
      return { problem: 'app-failed', error: started.error };
    }
    running.push({ name: app.name, url: started.url, ready: app.ready });
  }
  // A trial start (the preflight's) keeps no ports: the run's QA chooses its apps by the change.
  if (remember) {
    writeFileSync(APPS_FILE(), JSON.stringify(running, null, 2));
    writeFileSync(SETTINGS_FILE(), JSON.stringify(settings));
  }
  return { apps: running };
}

/** The secrets qa_login_test reads, by name: they reach no log, no report and no test but the sign-in. */
export const secretNames = (login: string) => loginVariables(login).names;

/**
 * The accounts of qa_users, a line per lane with its first and second user, or what is wrong
 * with the list. Every lane has the same users, so a scenario of two users runs in any of them.
 */
export function qaUsers(users: string): string[][] | string {
  const lines = users.split('\n').map(line => line.split(',').map(user => user.trim()).filter(Boolean)).filter(line => line.length);
  if (lines.length > MAX_LANES) return `qa_users has ${lines.length} lines; QA runs ${MAX_LANES} testers at most, a line of accounts each.`;
  const wide = lines.find(line => line.length > 2);
  if (wide) return `qa_users names ${wide.length} accounts on a line; a line has the first user and, optionally, the second.`;
  if (new Set(lines.map(line => line.length)).size > 1) return 'Every line of qa_users must name the same number of accounts: the first user, or the first and the second.';
  const all = lines.flat();
  if (new Set(all).size < all.length) return 'qa_users names an account twice; each tester needs accounts of its own.';
  return lines;
}

/**
 * The lanes QA runs: a line of qa_users each; one, sharing the account, when qa_login_test signs
 * in without them, and for a guest: testers without accounts of their own would share the app's data.
 */
export function laneCount(login: string, users: string[][]): number {
  if (!login.trim()) return 1;
  return Math.max(1, users.length);
}
/** Replaces the values of the sign-in secrets in a text that may reach a log or a report. */
export function redactor(login: string): (text: string) => string {
  const values = secretNames(login).map(name => process.env[name] ?? '').filter(value => value.length >= 4);
  return text => values.reduce((out, value) => out.replaceAll(value, '[secret]'), text);
}

/** Writes the sign-in test of the settings as they are now, with its own config: a run may go on with other ones. */
function writeSignIn(loginTest: string, dir: string) {
  writeFileSync(join(dir, 'sign-in.config.mjs'), `import config from './playwright.config.mjs';
export default {
  ...config,
  testDir: '.',
  testMatch: /sign-in\\.spec\\.ts$/,
  reporter: 'line',
  use: { ...config.use, storageState: undefined, video: 'off' },
  projects: [config.projects[0]],
};
`);
  writeFileSync(join(dir, 'sign-in.spec.ts'), `import { test, expect } from 'playwright/test';

test('sign in', async ({ page }) => {
  await (async () => {
${loginTest.trim().split('\n').map(line => `    ${line}`).join('\n')}
  })();
  await page.context().storageState({ path: process.env.EW_QA_AUTH, indexedDB: true });
});
`);
}

/** The private folder of the saved sign-in: in the system's temporary folder, only this user can read it. */
const PRIVATE_DIR_FILE = () => join(RUNTIME_DIR(), 'private-dir');
const PRIVATE_PREFIX = 'ew-qa-';
const PRIVATE_TIMER_FILE = () => join(RUNTIME_DIR(), 'private-timer');

/**
 * Signs in with qa_login_test, without a model and with its secrets, once per account of
 * qa_users (`process.env.EW_QA_USER` names it; once with none when qa_users is empty), and saves
 * each browser session (cookies, local storage, IndexedDB) to a private file. A lane's pages and
 * tests start from its first user's, `secondPage` from its second's. The testers' servers and
 * every replay of a recorded test get those files, never the secrets. A sign-in that fails is tried
 * once more: it is often the first page a just started app has to build. Returns each lane's files
 * ('' with no qa_login_test), or why a sign-in failed. Run after each start of the apps: a
 * restarted app (an emulator) may not know the earlier session.
 */
export function signIn(login: string, users: string, project = QA_DIR()): { lanes: Sessions[]; error: string } {
  const accounts = qaUsers(users);
  if (typeof accounts === 'string') return { lanes: [], error: accounts };
  const none = { auth: '', second: '' };
  if (!login.trim()) return { lanes: Array.from({ length: laneCount(login, accounts) }, () => none), error: '' };
  writeSignIn(login, project);
  removePrivate();
  const dir = mkdtempSync(join(tmpdir(), PRIVATE_PREFIX));
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  writeFileSync(PRIVATE_DIR_FILE(), dir);
  // Gone after two hours, as the apps are, even when the run is cancelled before the stop.
  // Not with the apps' processes: the stop ends it only once the folder is gone.
  const timer = spawn('sh', ['-c', 'sleep 7200; rm -rf "$1"', 'sh', dir], { detached: true, stdio: 'ignore' });
  timer.unref();
  writeFileSync(PRIVATE_TIMER_FILE(), String(timer.pid));
  const lanes: Sessions[] = [];
  for (const [lane, users] of (accounts.length ? accounts : [['']]).entries()) {
    const sessions: string[] = [];
    for (const [index, user] of users.entries()) {
      const auth = join(dir, `lane-${lane + 1}${index === 0 ? '' : '-second'}.json`);
      const attempt = () => spawnSync('node', [join(playwrightDir(), 'cli.js'), 'test', '-c', 'sign-in.config.mjs'], {
        cwd: project,
        encoding: 'utf8',
        timeout: 5 * 60_000,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, EW_QA_AUTH: auth, EW_QA_OUT: './sign-in-results', EW_QA_USER: user },
      });
      let run = attempt();
      if (run.status !== 0 || !existsSync(auth)) run = attempt();
      if (run.status !== 0 || !existsSync(auth)) {
        const output = redactor(login)(`${run.stdout ?? ''}${run.stderr ?? ''}`).replace(/\u001b\[[0-9;]*m/g, '');
        return { lanes: [], error: `qa_login_test did not sign in${user ? ` ${index === 0 ? 'the first' : 'the second'} user of line ${lane + 1} of qa_users` : ''} (exit ${run.status ?? run.signal}, tried twice). Its log ends with:\n${user ? `${user}: ` : ''}${output.slice(-3000)}` };
      }
      sessions.push(auth);
    }
    lanes.push({ auth: sessions[0], second: sessions[1] ?? '' });
  }
  return { lanes, error: '' };
}

/**
 * The environment of a test the tester wrote: no sign-in secret (the test is the tester's code),
 * the saved session, and where its results go.
 */
export function testEnv(login: string, sessions: Sessions, extra: Record<string, string> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, ...extra, EW_QA_AUTH: sessions.auth, EW_QA_AUTH_SECOND: sessions.second };
  for (const name of secretNames(login)) delete env[name];
  return env;
}

/**
 * Removes the saved sign-in's folder, then its two-hour timer. A folder this step cannot vouch
 * for (its record lost or pointing elsewhere) is left, and so is the timer, which removes it.
 */
function removePrivate() {
  if (!existsSync(PRIVATE_DIR_FILE())) return;
  const dir = readFileSync(PRIVATE_DIR_FILE(), 'utf8').trim();
  // Only a folder this step made: in the temporary folder, with its prefix, owned by this user, not a link.
  if (dirname(dir) !== tmpdir() || !basename(dir).startsWith(PRIVATE_PREFIX)) return;
  const folder = (() => { try { return lstatSync(dir); } catch { return undefined; } })();
  if (folder && (!folder.isDirectory() || folder.uid !== process.getuid?.())) return;
  rmSync(dir, { recursive: true, force: true });
  rmSync(PRIVATE_DIR_FILE(), { force: true });
  if (!existsSync(PRIVATE_TIMER_FILE())) return;
  try {
    process.kill(-Number(readFileSync(PRIVATE_TIMER_FILE(), 'utf8')), 'SIGTERM');
  } catch {
    // already gone
  }
  rmSync(PRIVATE_TIMER_FILE(), { force: true });
}

/** When the process started, as `ps` gives it in UTC and the C locale; '' when there is no such process. */
function startTime(pid: number): string {
  const env = { ...process.env, TZ: 'UTC', LC_ALL: 'C' };
  return (spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env }).stdout ?? '').trim();
}

/** The process groups among `groups` that still have a process that has not ended. */
function runningGroups(groups: number[]): number[] {
  const listed = spawnSync('ps', ['-A', '-o', 'pgid=', '-o', 'stat='], { encoding: 'utf8' }).stdout ?? '';
  const running = new Set(
    listed.split('\n').map(line => line.trim().split(/\s+/)).filter(([, stat]) => stat && !stat.startsWith('Z')).map(([group]) => Number(group)),
  );
  return groups.filter(group => running.has(group));
}

function signalGroups(groups: number[], signal: 'SIGTERM' | 'SIGKILL') {
  for (const group of groups) {
    try {
      process.kill(-group, signal);
    } catch {
      // already gone
    }
  }
}

/** Waits until none of `groups` runs, at most `ms`; returns those still running. */
function waitForGroups(groups: number[], ms: number): number[] {
  const until = Date.now() + ms;
  let left = runningGroups(groups);
  while (left.length && Date.now() < until) {
    Bun.sleepSync(200);
    left = runningGroups(left);
  }
  return left;
}

/** Writes each lane's tester MCP config, for the sessions it signs in with. */
export function writeTesterConfigs(lanes: Sessions[], login: string, playwright: string, guard: string, dir = QA_DIR()) {
  lanes.forEach((sessions, index) => {
    const lane = index + 1;
    writeFileSync(mcpFile(lane), JSON.stringify({ mcpServers: { playwright: testerServer(dir, sessions, login, playwright, guard, lane) } }));
  });
}

/** The started apps that no longer answer at their ready path (a refused connection or a 5xx), by name. */
export async function appsDown(): Promise<string[]> {
  if (!existsSync(APPS_FILE())) return [];
  const apps = JSON.parse(readFileSync(APPS_FILE(), 'utf8')) as Running[];
  const answers = await Promise.all(
    apps.map(app => fetch(`${app.url}${app.ready ?? '/'}`, { signal: AbortSignal.timeout(10_000) }).then(r => r.status < 500, () => false)),
  );
  return apps.filter((_, i) => !answers[i]).map(app => app.name);
}

/**
 * Starts the apps of this QA again, on their ports and after the seed, signs in again (a restarted
 * emulator may not know the earlier sessions) and points the testers' configs at the new sessions.
 * Run between the testers' sessions, never during one. Returns why it failed, or the new sessions
 * and the login test, which the tests run with.
 */
export async function restartApps(guard: string, deadline: number): Promise<{ error: string } | { lanes: Sessions[]; login: string }> {
  if (!existsSync(SETTINGS_FILE())) return { error: 'QA kept no record of how it started the apps.' };
  const settings = JSON.parse(readFileSync(SETTINGS_FILE(), 'utf8')) as Settings;
  const started = await startApps(settings, deadline);
  if ('problem' in started) return { error: started.error };
  const signed = signIn(settings.login, settings.users);
  if (signed.error) {
    stopApp();
    return { error: signed.error };
  }
  writeTesterConfigs(signed.lanes, settings.login, playwrightDir(), guard);
  return { lanes: signed.lanes, login: settings.login };
}

/**
 * Stops the apps the last start in this checkout began, a cancelled run's included, and waits
 * until they have ended, so their ports are free for the next start; removes the QA node's MCP
 * config and the saved sign-in, whatever happened. A group whose leader's pid now belongs to a
 * process started at another time is not ours and is left alone.
 */
export function stopApp() {
  for (let lane = 1; lane <= MAX_LANES; lane += 1) rmSync(mcpFile(lane), { force: true });
  removePrivate();
  if (!existsSync(PIDS_FILE())) return;
  const groups = readFileSync(PIDS_FILE(), 'utf8').split('\n').filter(Boolean).flatMap(line => {
    const [pid, ...started] = line.split(' ');
    const now = startTime(Number(pid));
    return now && started.length && now !== started.join(' ') ? [] : [Number(pid)];
  });
  signalGroups(groups, 'SIGTERM');
  const stuck = waitForGroups(groups, STOP_GRACE_MS);
  signalGroups(stuck, 'SIGKILL');
  waitForGroups(stuck, 5000);
  rmSync(PIDS_FILE(), { force: true });
}

/**
 * The limit of one call of the tester's browser tool, by qa-tool-guard: above what an action
 * (10 s), a page load (30 s) or a recorded test (3 min) the server runs may take.
 */
const TOOL_CALL_MS = 5 * 60_000;

/**
 * The command of the tester's browser tool for the QA project `dir`: Playwright's test MCP
 * server behind qa-tool-guard, which limits each call and gives `dir` as the workspace. The tests
 * the tester writes run inside the server: it gets the saved sessions and none of the sign-in
 * secrets, which `env -u` takes out of whatever environment it inherits.
 */
export function testerServer(dir: string, sessions: Sessions, login: string, playwright: string, guard: string, lane = 1): { command: string; args: string[] } {
  const unset = secretNames(login).flatMap(name => ['-u', name]);
  // Each lane's runs write to a folder of their own: Playwright empties the output folder a run starts with.
  return {
    command: process.execPath,
    args: [guard, String(TOOL_CALL_MS), dir, toolErrorsFile(lane, dir), 'sh', '-c', 'cd "$1" || exit 1; shift; exec "$@"', 'sh', dir, 'env', ...unset,
      `EW_QA_AUTH=${sessions.auth}`, `EW_QA_AUTH_SECOND=${sessions.second}`, `EW_QA_OUT=./tester-results/lane-${lane}`,
      'node', join(playwright, 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs'],
  };
}

/** The error answers a lane's tester got from its browser tool, a JSON line each (qa-tool-guard writes them). */
export const toolErrorsFile = (lane: number, dir = QA_DIR()) => join(dir, 'lanes', String(lane), 'tool-errors.jsonl');

/**
 * The test module the tester's tests import (`ew-qa`): Playwright's `test` and `expect`, with
 * `test.use({ slowNetwork: true })` for a slow network to the app's data: each fetch and XHR
 * request waits SLOW_DATA_MS before it goes out, while the page and its scripts load at full
 * speed (throttling those too would hold a dev server's hundreds of modules for many minutes);
 * and `secondPage`, a page of its own browser context signed in as the second user of qa_users.
 */
function writeQaModule(dir: string) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'ew-qa', type: 'module', main: 'index.mjs' }));
  writeFileSync(join(dir, 'index.mjs'), `import { test as base, expect } from 'playwright/test';

export { expect };

const SLOW_DATA_MS = 2000;

async function slow(page) {
  await page.route('**/*', async route => {
    const kind = route.request().resourceType();
    if (kind === 'fetch' || kind === 'xhr') await new Promise(resolve => setTimeout(resolve, SLOW_DATA_MS));
    await route.fallback();
  });
}

export const test = base.extend({
  slowNetwork: [false, { option: true }],
  page: async ({ page, slowNetwork }, use) => {
    if (slowNetwork) await slow(page);
    await use(page);
  },
  secondPage: async ({ browser, baseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, permissions, slowNetwork }, use) => {
    const storageState = process.env.EW_QA_AUTH_SECOND;
    if (!storageState) throw new Error('There is no second user: qa_users names one account or none.');
    const context = await browser.newContext({ baseURL, viewport, isMobile, hasTouch, userAgent, deviceScaleFactor, permissions, storageState });
    const page = await context.newPage();
    if (slowNetwork) await slow(page);
    await use(page);
    await context.close();
  },
});
`);
}

/**
 * Writes the Playwright project of the recorded tests into `qa/`: the config (a `desktop`
 * project, and a `mobile` one for tests under `tests/mobile/`), the seed test the tester's pages
 * start from, and links to the
 * Playwright package the tests import. Every test starts from the session `signIn` saved
 * (EW_QA_AUTH); video and the output folder come from the environment of each run.
 */
export function writeTestProject(apps: Running[], mobile: boolean, playwright: string, secondUser = false, dir = QA_DIR()) {
  mkdirSync(join(dir, 'tests', 'mobile'), { recursive: true });
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  for (const name of ['playwright', 'playwright-core']) {
    const link = join(dir, 'node_modules', name);
    const target = name === 'playwright' ? playwright : [join(playwright, '..', 'playwright-core'), join(playwright, 'node_modules', 'playwright-core')].find(existsSync) ?? '';
    const present = (() => { try { return lstatSync(link); } catch { return undefined; } })();
    if (present) rmSync(link, { recursive: true, force: true });
    if (target) symlinkSync(target, link);
  }
  writeFileSync(join(dir, 'playwright.config.mjs'), `import { devices } from 'playwright/test';
const out = process.env.EW_QA_OUT || './results';
export default {
  testDir: './tests',
  outputDir: out,
  timeout: 180000,
  workers: 1,
  reporter: [['json', { outputFile: out + '/report.json' }]],
  use: {
    baseURL: ${JSON.stringify(apps[0]?.url ?? '')},
    headless: true,
    permissions: ['clipboard-read', 'clipboard-write'],
    storageState: process.env.EW_QA_AUTH || undefined,
    // An action on what never becomes clickable (an element under another) fails, as a step of
    // the tester or of a replay, instead of waiting without end.
    actionTimeout: 10000,
    navigationTimeout: 30000,
    video: process.env.EW_QA_VIDEO === 'on' ? 'on' : 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', testIgnore: /mobile\\//, use: { ...devices['Desktop Chrome'] } },${mobile ? `
    { name: 'mobile', testMatch: /(mobile\\/.*|seed[\\w-]*)\\.spec\\.ts$/, use: { ...devices['Pixel 7'] } },` : ''}
  ],
};
`);
  writeQaModule(join(dir, 'node_modules', 'ew-qa'));
  // The pages the tester starts from: signed in as the first user, the same on a slow network,
  // and signed in as the second user when qa_users names one.
  const seed = (use: string) => `import { test } from 'ew-qa';
${use}
test('seed', async ({ page }) => {
  await page.goto('/');
});
`;
  writeFileSync(join(dir, 'tests', 'seed.spec.ts'), seed(''));
  writeFileSync(join(dir, 'tests', 'seed-slow-network.spec.ts'), seed('test.use({ slowNetwork: true });\n'));
  if (secondUser) writeFileSync(join(dir, 'tests', 'seed-second-user.spec.ts'), seed('test.use({ storageState: process.env.EW_QA_AUTH_SECOND });\n'));
}

/**
 * The variables `process.env.NAME` the sign-in test reads, and those the environment does not set.
 * They are the secrets kept from the tester, so any other read of the environment (a bracket, a
 * destructuring, a lowercase name) is `unread`: its secret would not be kept out.
 */
export function loginVariables(test: string, env: NodeJS.ProcessEnv = process.env): { names: string[]; missing: string[]; unread: boolean } {
  // EW_QA_USER is the account of qa_users the pack signs in, not a secret.
  const names = [...new Set([...test.matchAll(/process\.env\.([A-Z_][A-Z0-9_]*)\b/g)].map(match => match[1]))].filter(name => name !== 'EW_QA_USER');
  const reads = [...test.matchAll(/process\.env\b/g)].length;
  return { names, missing: names.filter(name => !env[name]), unread: reads > [...test.matchAll(/process\.env\.[A-Z_][A-Z0-9_]*\b/g)].length };
}

/** What is wrong with how the sign-in test reads its secrets, or '' when nothing is. */
export function loginProblem(test: string, env: NodeJS.ProcessEnv = process.env): string {
  const { missing, unread } = loginVariables(test, env);
  if (unread) return 'qa_login_test reads the environment in a form other than process.env.NAME with an uppercase NAME, so its secrets could not be kept from the QA tester: write each one as process.env.NAME.';
  if (missing.length) return `qa_login_test reads ${missing.join(', ')}, which the run's environment does not set: add them to the repository's .archon/.env or ~/.archon/.env.`;
  return '';
}

/** `first_error` is why the first run failed when `status` is that of a second one, else ''. */
export type TestResult = { file: string; project: string; status: 'passed' | 'failed'; error: string; first_error: string; video: string; screenshot: string };

/**
 * Runs recorded tests with Playwright's runner, no model: the files given, video on or off, into
 * an output folder of their own, signed in by the saved session `auth` and without the sign-in
 * secrets. Those that fail run once more after the others, and that result stands: the first tests
 * after a start meet a development server that still builds its pages, and time out on a page that
 * works. Returns each test's result, or the runner's error when it reported none.
 */
export async function runTests(files: string[], video: boolean, out: string, login: string, sessions: Sessions, dir = QA_DIR()): Promise<{ results: TestResult[]; error: string }> {
  const first = await runOnce(files, video, out, login, sessions, dir);
  const failed = first.results.filter(r => r.status === 'failed');
  const second = await runOnce([...new Set(failed.map(r => r.file))], video, `${out}-again`, login, sessions, dir);
  const again = (r: TestResult) => second.results.find(s => failed.includes(r) && s.file === r.file && s.project === r.project);
  return { results: first.results.map(r => ({ ...(again(r) ?? r), first_error: again(r) ? r.error : '' })), error: first.error };
}

async function runOnce(files: string[], video: boolean, out: string, login: string, sessions: Sessions, dir: string): Promise<{ results: TestResult[]; error: string }> {
  if (!files.length) return { results: [], error: '' };
  rmSync(join(dir, out), { recursive: true, force: true });
  // Not spawnSync: the lanes' runs go side by side, each with its own accounts.
  const run = await new Promise<{ status: number | null; signal: string | null; output: string }>(resolve => {
    const child = spawn('node', [join(playwrightDir(), 'cli.js'), 'test', '-c', 'playwright.config.mjs', ...files], {
      cwd: dir,
      env: testEnv(login, sessions, { EW_QA_OUT: `./${out}`, EW_QA_VIDEO: video ? 'on' : 'off' }),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-64 * 1024);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => child.kill('SIGKILL'), 60 * 60_000);
    child.on('error', error => {
      clearTimeout(timer);
      resolve({ status: null, signal: null, output: `${output}${error.message}` });
    });
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      resolve({ status, signal, output });
    });
  });
  const report = join(dir, out, 'report.json');
  if (!existsSync(report)) return { results: [], error: `The Playwright runner wrote no report (exit ${run.status ?? run.signal}): ${run.output.slice(-3000)}` };
  type Spec = { file: string; tests: { projectName: string; results: { status: string; error?: { message?: string }; attachments?: { name: string; path?: string }[] }[] }[] };
  type Suite = { specs?: Spec[]; suites?: Suite[] };
  const specs = (suite: Suite): Spec[] => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
  const parsed = JSON.parse(readFileSync(report, 'utf8')) as Suite;
  const results = specs(parsed).flatMap(spec =>
    spec.tests.map(test => {
      const last = test.results.at(-1);
      const attachment = (name: string) => last?.attachments?.find(a => a.name === name)?.path ?? '';
      return {
        file: `tests/${spec.file}`,
        project: test.projectName,
        status: last?.status === 'passed' ? ('passed' as const) : ('failed' as const),
        error: (last?.error?.message ?? (last ? '' : 'did not run')).replace(/\u001b\[[0-9;]*m/g, '').slice(0, 2000),
        first_error: '',
        video: attachment('video'),
        screenshot: attachment('screenshot'),
      };
    }),
  );
  return { results, error: '' };
}
