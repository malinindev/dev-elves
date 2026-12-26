// The apps blind QA runs against, the sign-in of its test accounts and the browser each tester gets.
// Each start runs the seed (qa_seed_command) and the apps again, so a round starts from a known
// state, on the ports of the first start. The browser is Playwright's MCP server behind
// qa-tool-guard, a lane each, signed in before the tester gets it: no secret reaches a tester.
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
/** What the testers work on and give back, and all they may open: `qa/` of the run's artifacts. */
export const QA_DIR = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa');
/** The text files the scenarios add, `[{ scenario, name, content }]`, as the plan gives them. */
export const SCENARIO_FILES = 'qa/scenario-files.json';
/**
 * The files the scenarios need and QA did not have, by scenario ID, as the last start that was to
 * check the scenario found it. A run of a version before 0.22.0 has none.
 */
export const MISSING_FILES = 'qa/missing-files.json';
/** The files that came with the task, from the planner, and those the author made for the scenarios, in `qa/`. */
export const MADE_DIR = () => join(QA_DIR(), 'made');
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
/** The URL of each app, kept from the first start: a round's testers are told them once. */
const APPS_FILE = () => join(RUNTIME_DIR(), 'apps.json');
/** The commit the checkout was on when the apps last started. */
const STARTED_ON_FILE = () => join(RUNTIME_DIR(), 'started-on');
const READY_TIMEOUT_MS = 5 * 60_000;
/** The settings of the QA start, kept so a restart of the apps between testers starts the same ones. */
const SETTINGS_FILE = () => join(RUNTIME_DIR(), 'settings.json');
/** Each lane's saved sessions, for the configs of its testers. */
const SESSIONS_FILE = () => join(RUNTIME_DIR(), 'sessions.json');
/** The process that starts the apps ahead of QA (qa-ahead.ts), while it does: `<pid> <start time>`. */
export const AHEAD_FILE = () => join(RUNTIME_DIR(), 'ahead.pid');
/** How long the apps and the saved sign-in outlive a run that never stopped them. */
const LIFETIME_S = 6 * 60 * 60;

/** The Playwright package `@playwright/mcp` brings, whose test runner signs QA in; '' when absent. */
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
const headCommit = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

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

/** Archon's process, the parent of every script step; a process of the pack's own is told it. */
export const runProcess = () => Number(process.env.EW_RUN_PID) || process.ppid;
/**
 * Runs a command that ends with the run ($1, runProcess): Archon leaves what a step started
 * running, so a cancelled run's apps would hold their ports. The watcher is in the app's process
 * group, which a stop ends as a whole.
 */
const END_WITH_RUN = '(while kill -0 "$1" 2>/dev/null; do sleep 2; done; kill -TERM 0) & shift; exec "$@"';

async function startApp(app: App, port: number, guard: string, deadline: number, redact: (text: string) => string): Promise<{ url: string } | { error: string }> {
  const url = `http://localhost:${port}`;
  const logFile = join(RUNTIME_DIR(), `app-${app.name}.log`);
  const log = openSync(logFile, 'a');
  const child = spawn('bash', ['-c', END_WITH_RUN, 'bash', String(runProcess()), guard, '--kill-after=30s', `${LIFETIME_S}s`, 'bash', '-c', app.start], {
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
export async function startApps(settings: Settings, deadline: number): Promise<Started> {
  const apps = configuredApps(settings);
  if (typeof apps === 'string') return { problem: 'not-configured', error: apps };
  if (apps.length === 0) return { problem: 'not-configured', error: 'Set qa_start_command, or qa_apps for several apps.' };
  const guard = Bun.which('timeout') ?? Bun.which('gtimeout');
  if (!guard) return { problem: 'tool-missing', error: 'timeout (GNU coreutils) is not installed on this machine: run toolchain/setup.sh' };
  stopApp();
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  mkdirSync(QA_DIR(), { recursive: true });
  const redact = redactor(settings.login);
  // The seed too reads the code as it is now.
  const startedOn = headCommit();
  const seed = settings.seed.trim();
  if (seed) {
    const seeded = spawnSync(guard, ['--kill-after=30s', '5m', 'bash', '-c', seed], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const log = redact(`${seeded.stdout ?? ''}${seeded.stderr ?? ''}`);
    writeFileSync(join(RUNTIME_DIR(), 'seed.log'), log);
    if (seeded.status !== 0) return { problem: 'environment', error: `qa_seed_command failed (exit ${seeded.status ?? seeded.signal}). Its log ends with:\n${log.slice(-3000)}` };
  }
  writeFileSync(STARTED_ON_FILE(), startedOn);
  const saved = existsSync(APPS_FILE()) ? (JSON.parse(readFileSync(APPS_FILE(), 'utf8')) as Running[]) : [];
  const running: Running[] = [];
  for (const app of appsForChange(apps, settings.base)) {
    const kept = saved.find(s => s.name === app.name);
    const port = kept ? Number(new URL(kept.url).port) : await freePort();
    const started = await startApp(app, port, guard, deadline, redact);
    if ('error' in started) {
      stopApp();
      return { problem: 'app-failed', error: started.error };
    }
    running.push({ name: app.name, url: started.url, ready: app.ready });
  }
  writeFileSync(APPS_FILE(), JSON.stringify(running, null, 2));
  writeFileSync(SETTINGS_FILE(), JSON.stringify(settings));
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

/**
 * Writes the Playwright project that signs in, and returns its folder: the test of the settings as
 * they are now, for a run may go on with other ones, and links to the Playwright package it imports.
 */
function writeSignIn(loginTest: string, url: string): string {
  const dir = join(RUNTIME_DIR(), 'sign-in');
  const playwright = playwrightDir();
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'node_modules'), { recursive: true });
  const core = [join(playwright, '..', 'playwright-core'), join(playwright, 'node_modules', 'playwright-core')].find(existsSync);
  symlinkSync(playwright, join(dir, 'node_modules', 'playwright'));
  if (core) symlinkSync(core, join(dir, 'node_modules', 'playwright-core'));
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'ew-sign-in', type: 'module' }));
  writeFileSync(join(dir, 'playwright.config.mjs'), `import { devices } from 'playwright/test';
export default {
  testDir: '.',
  testMatch: /sign-in\\.spec\\.ts$/,
  outputDir: './results',
  timeout: 180000,
  workers: 1,
  reporter: 'line',
  use: { ...devices['Desktop Chrome'], baseURL: ${JSON.stringify(url)}, headless: true, actionTimeout: 10000, navigationTimeout: 30000 },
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
  return dir;
}

/** The private folder of the saved sign-in: in the system's temporary folder, only this user can read it. */
const PRIVATE_DIR_FILE = () => join(RUNTIME_DIR(), 'private-dir');
const PRIVATE_PREFIX = 'ew-qa-';
const PRIVATE_TIMER_FILE = () => join(RUNTIME_DIR(), 'private-timer');

/**
 * Signs in with qa_login_test, without a model and with its secrets, once per account of
 * qa_users (`process.env.EW_QA_USER` names it; once with none when qa_users is empty), and saves
 * each browser session (cookies, local storage, IndexedDB) to a private file: a lane's browser
 * starts from its first user's, its second browser from its second's. The testers' servers get
 * those files, never the secrets. A sign-in that fails is tried once more: it is often the first page a just started app has to build. Returns each lane's files
 * ('' with no qa_login_test), or why a sign-in failed. Run after each start of the apps: a
 * restarted app (an emulator) may not know the earlier session.
 */
export function signIn(login: string, users: string, url: string): { lanes: Sessions[]; error: string } {
  const accounts = qaUsers(users);
  if (typeof accounts === 'string') return { lanes: [], error: accounts };
  const none = { auth: '', second: '' };
  if (!login.trim()) return keepSessions(Array.from({ length: laneCount(login, accounts) }, () => none));
  const project = writeSignIn(login, url);
  removePrivate();
  const dir = mkdtempSync(join(tmpdir(), PRIVATE_PREFIX));
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  writeFileSync(PRIVATE_DIR_FILE(), dir);
  // Gone when the apps are, even when the run is cancelled before the stop.
  // Not with the apps' processes: the stop ends it only once the folder is gone.
  const timer = spawn('sh', ['-c', 'sleep "$2"; rm -rf "$1"', 'sh', dir, String(LIFETIME_S)], { detached: true, stdio: 'ignore' });
  timer.unref();
  writeFileSync(PRIVATE_TIMER_FILE(), String(timer.pid));
  const lanes: Sessions[] = [];
  for (const [lane, users] of (accounts.length ? accounts : [['']]).entries()) {
    const sessions: string[] = [];
    for (const [index, user] of users.entries()) {
      const auth = join(dir, `lane-${lane + 1}${index === 0 ? '' : '-second'}.json`);
      const attempt = () => spawnSync('node', [join(playwrightDir(), 'cli.js'), 'test', '-c', 'playwright.config.mjs'], {
        cwd: project,
        encoding: 'utf8',
        timeout: 5 * 60_000,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, EW_QA_AUTH: auth, EW_QA_USER: user },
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
  return keepSessions(lanes);
}
function keepSessions(lanes: Sessions[]) {
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  writeFileSync(SESSIONS_FILE(), JSON.stringify(lanes));
  return { lanes, error: '' };
}

/**
 * Removes the saved sign-in's folder, then its timer. A folder this step cannot vouch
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

/** The viewport and the video of each device a tester works on; a phone is Playwright's own description of it. */
export const DEVICES: Record<string, { args: string[]; video: { width: number; height: number } }> = {
  desktop: { args: ['--viewport-size', '1280x720'], video: { width: 1280, height: 720 } },
  mobile: { args: ['--device', 'Pixel 7'], video: { width: 412, height: 838 } },
};
/**
 * The limit of one call of the tester's browser tool, by qa-tool-guard: above what an action (10 s)
 * or a page load (50 s) may take before the tool itself says it failed.
 */
const TOOL_CALL_MS = 60_000;

/** What the guard is told: its first argument, as JSON. `video`: this browser may record. */
export type GuardSettings = { limit_ms: number; root: string; lane_dir: string; video: boolean };

/**
 * The command of a tester's browser: Playwright's MCP server behind qa-tool-guard, in `dir`, the
 * only folder it reads files from. It gets the saved session and none of the sign-in secrets, which
 * `env -u` takes out of whatever environment it inherits.
 */
export function testerServer(guard: string, lane: number, device: string, session: string, login: string, second = false, dir = QA_DIR()): { command: string; args: string[] } {
  const unset = secretNames(login).flatMap(name => ['-u', name]);
  const folder = laneDir(lane, dir);
  const settings: GuardSettings = { limit_ms: TOOL_CALL_MS, root: dir, lane_dir: folder, video: !second };
  return {
    command: process.execPath,
    args: [guard, JSON.stringify(settings), 'sh', '-c', 'cd "$1" || exit 1; shift; exec "$@"', 'sh', dir, 'env', ...unset,
      'playwright-mcp', '--headless', '--isolated', '--ignore-roots', '--caps', 'vision,devtools', ...(DEVICES[device] ?? DEVICES.desktop as { args: string[] }).args,
      '--grant-permissions', 'clipboard-read,clipboard-write', '--timeout-action', '10000', '--timeout-navigation', '50000',
      '--output-dir', join(folder, second ? 'out-second' : 'out'), ...(session ? ['--storage-state', session] : [])],
  };
}
export const laneDir = (lane: number, dir = QA_DIR()) => join(dir, 'lanes', String(lane));
/** The error answers a lane's tester got from its browser tool, a JSON line each (qa-tool-guard writes them). */
export const toolErrorsFile = (lane: number, dir = QA_DIR()) => join(laneDir(lane, dir), 'tool-errors.jsonl');

/** Writes the MCP config of a lane's next tester: its browser on this device and, when the lane has one, the second user's. */
export function writeTesterConfig(lane: number, device: string, guard: string) {
  const { login } = JSON.parse(readFileSync(SETTINGS_FILE(), 'utf8')) as Settings;
  const { auth = '', second = '' } = (JSON.parse(readFileSync(SESSIONS_FILE(), 'utf8')) as Sessions[])[lane - 1] ?? {};
  const server = (session: string, other = false) => testerServer(guard, lane, device, session, login, other);
  writeFileSync(mcpFile(lane), JSON.stringify({ mcpServers: { playwright: server(auth), ...(second && { second_user: server(second, true) }) } }));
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
 * Starts the apps of this QA again, on their ports and after the seed, and signs in again: a
 * restarted emulator may not know the earlier sessions. Run between the testers' sessions, never
 * during one. Returns why it failed, or ''; `signedOut`: the apps started, and the accounts could not sign in.
 */
export async function restartApps(deadline: number): Promise<{ error: string; signedOut: boolean }> {
  if (!existsSync(SETTINGS_FILE())) return { error: 'QA kept no record of how it started the apps.', signedOut: false };
  const settings = JSON.parse(readFileSync(SETTINGS_FILE(), 'utf8')) as Settings;
  const started = await startApps(settings, deadline);
  if ('problem' in started) return { error: started.error, signedOut: false };
  const { error } = signIn(settings.login, settings.users, started.apps[0]?.url ?? '');
  if (error) stopApp();
  return { error, signedOut: Boolean(error) };
}

/** Whether the process a `<pid> <start time>` line names still runs. */
function isRunning(line: string): boolean {
  const [pid, ...started] = line.trim().split(' ');
  const now = startTime(Number(pid));
  return Boolean(now) && now === started.join(' ');
}
/** Whether something still starts the apps ahead of QA; `mine` when that is this process. */
export function aheadStart(): { running: boolean; mine: boolean; pid: number } {
  const line = existsSync(AHEAD_FILE()) ? readFileSync(AHEAD_FILE(), 'utf8') : '';
  const pid = Number(line.split(' ')[0]);
  return { running: isRunning(line), mine: pid === process.pid, pid };
}
export function noteAhead(pid: number) {
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  writeFileSync(AHEAD_FILE(), `${pid} ${startTime(pid)}`);
}
/** A start command that builds serves what it built, not what the code has become since. */
const servesBuild = (app: App) => /\bbuild\b/.test(app.start);
/**
 * The apps a round needs, when the last start left them all running and it can use them: they
 * answer, and no code has changed since when one serves a build or a seed made their data. Otherwise [].
 */
export async function runningApps(settings: Settings): Promise<Running[]> {
  const configured = configuredApps(settings);
  if (typeof configured === 'string' || !existsSync(PIDS_FILE()) || !existsSync(APPS_FILE()) || (await appsDown()).length) return [];
  const running = JSON.parse(readFileSync(APPS_FILE(), 'utf8')) as Running[];
  const needed = appsForChange(configured, settings.base);
  const startedOn = existsSync(STARTED_ON_FILE()) ? readFileSync(STARTED_ON_FILE(), 'utf8') : '';
  const usable = needed.every(app => running.some(({ name }) => name === app.name)) && (startedOn === headCommit() || !(settings.seed.trim() || needed.some(servesBuild)));
  // The first of them is the one the accounts sign in at.
  return usable ? running.filter(({ name }) => needed.some(app => app.name === name)) : [];
}

/**
 * Stops the apps the last start in this checkout began, a cancelled run's included, and waits
 * until they have ended, so their ports are free for the next start; removes the QA node's MCP
 * config and the saved sign-in, whatever happened. A group whose leader's pid now belongs to a
 * process started at another time is not ours and is left alone.
 */
export function stopApp() {
  for (let lane = 1; lane <= MAX_LANES; lane += 1) rmSync(mcpFile(lane), { force: true });
  const ahead = aheadStart();
  if (ahead.running && !ahead.mine) signalGroups([ahead.pid], 'SIGKILL');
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
