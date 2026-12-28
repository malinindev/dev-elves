// The apps blind QA runs against, started by process-compose: the seed (qa_seed_command), then each app
// until it answers, all in one project per checkout. Each start runs the seed and the apps again, so a
// round starts from a known state, on the ports of the first start. The tester's browser and the
// sign-in are in qa-browser.ts.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';

export type App = { name: string; paths: string[]; start: string; ready: string };
export type Running = { name: string; url: string };
/**
 * The QA settings a start needs; `login` is qa_login_test, whose secrets never reach a log or a
 * test, and `users` is qa_users, the accounts it signs in, a line per tester working at once.
 */
export type Settings = { apps: string; command: string; ready_path: string; seed: string; base: string; login: string; users: string };

/**
 * Testers working at once, each in a lane of its own: its accounts (a line of qa_users), its
 * browser and its MCP config.
 */
export const MAX_LANES = 3;
/** A lane's tester MCP config, written into the checkout because Archon reads `mcp:` from there. */
export const mcpFile = (lane: number) => `.ew-qa-mcp-${lane}.json`;
/** What the testers work on and give back, and all they may open: `qa/` of the run's artifacts. */
export const QA_DIR = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa');
export const laneDir = (lane: number, dir = QA_DIR()) => join(dir, 'lanes', String(lane));
/** The text files the scenarios add, `[{ scenario, name, content }]`, as the plan gives them. */
export const SCENARIO_FILES = 'qa/scenario-files.json';
/**
 * The files the scenarios need and QA did not have, by scenario ID, as the last start that was to
 * check the scenario found it. A run of a version before 0.22.0 has none.
 */
export const MISSING_FILES = 'qa/missing-files.json';
/** The files that came with the task, from the planner, and those the author made for the scenarios, in `qa/`. */
export const MADE_DIR = () => join(QA_DIR(), 'made');
/** What QA runs on rather than reports: the apps' project, logs and ports. */
export const RUNTIME_DIR = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa-runtime');
/** What the last start began: its settings, the URL of each app and the commit the checkout was on. */
const STARTED_FILE = () => join(RUNTIME_DIR(), 'started.json');
type Start = { settings: Settings; apps: Running[]; commit: string };
const lastStart = (): Start | null => (existsSync(STARTED_FILE()) ? (JSON.parse(readFileSync(STARTED_FILE(), 'utf8')) as Start) : null);
const keepStart = (start: Start) => writeFileSync(STARTED_FILE(), JSON.stringify(start));
/** The settings of the last start, and the app the accounts sign in at: the first one. */
export function lastSettings(): { settings: Settings; url: string } {
  const start = lastStart();
  if (!start) throw new Error('QA kept no record of how it started the apps.');
  return { settings: start.settings, url: start.apps[0]?.url ?? '' };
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

/** GNU `timeout`, which macOS has as `gtimeout`. */
export const timeoutCommand = () => Bun.which('timeout') ?? Bun.which('gtimeout') ?? '';

/**
 * The socket of the checkout's process-compose. Named by the checkout, so the next start in it, of
 * any run, stops first what an earlier one left; short, for a socket's path has a limit.
 */
const SOCKET = () => `/tmp/ew-qa-${createHash('sha256').update(process.cwd()).digest('hex').slice(0, 16)}.sock`;
const compose = (...args: string[]) => spawnSync('process-compose', [...args, '--use-uds', '--unix-socket', SOCKET()], { encoding: 'utf8' });
type Process = { name: string; is_running: boolean; is_ready: string; exit_code: number; status: string };
/** The processes of the checkout's project; none when it has no project. */
function processes(): Process[] {
  if (!existsSync(SOCKET())) return [];
  const { stdout } = compose('process', 'list', '--output', 'json');
  try {
    return JSON.parse(stdout) as Process[];
  } catch {
    return [];
  }
}

const logOf = (name: string) => join(RUNTIME_DIR(), `${name}.log`);
/** The process `run` ends the project with it: when the run's process is gone (a cancelled run), or after six hours. */
const WATCH = 'while kill -0 "$EW_RUN_PID" 2>/dev/null; do sleep 2; done';
const [SEED, RUN] = ['qa-seed', 'qa-run'];
/** An app that answers anything but a server error is up. */
const READY = 'code=$(curl --silent --location --output /dev/null --max-time 10 --write-out "%{http_code}" "$1"); [ "$code" -ge 200 ] && [ "$code" -lt 500 ]';

type Problem = { problem: 'not-configured' | 'tool-missing' | 'app-failed' | 'environment'; error: string };
export type Started = { apps: Running[] } | Problem;

/**
 * Begins the seed and the apps the change needs, one after another, and does not wait for them
 * (`awaitApps`). Returns what is wrong with the settings or the machine, or null.
 */
export async function startApps(settings: Settings): Promise<Problem | null> {
  const configured = configuredApps(settings);
  if (typeof configured === 'string') return { problem: 'not-configured', error: configured };
  if (configured.length === 0) return { problem: 'not-configured', error: 'Set qa_start_command, or qa_apps for several apps.' };
  for (const [tool, found] of [['timeout (GNU coreutils)', timeoutCommand()], ['process-compose', Bun.which('process-compose')]]) {
    if (!found) return { problem: 'tool-missing', error: `${tool} is not installed on this machine: run toolchain/setup.sh` };
  }
  stopApp();
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  const saved = lastStart()?.apps ?? [];
  const apps: (App & { port: number })[] = [];
  for (const app of appsForChange(configured, settings.base)) {
    const kept = saved.find(s => s.name === app.name);
    apps.push({ ...app, port: kept ? Number(new URL(kept.url).port) : await freePort() });
  }
  // Each command in a file of its own: process-compose would fill in the variables of one in its config.
  const script = (name: string, text: string) => {
    const file = join(RUNTIME_DIR(), `${name}.sh`);
    writeFileSync(file, `${text}\n`);
    return `'${file}'`;
  };
  const ready = script('qa-ready', READY);
  const seed = settings.seed.trim();
  const after = (at: number) => (at ? { [apps[at - 1]?.name ?? '']: { condition: 'process_healthy' } } : seed ? { [SEED]: { condition: 'process_completed_successfully' } } : {});
  const processes = {
    [RUN]: { command: `${timeoutCommand()} 6h bash ${script(RUN, WATCH)}`, availability: { exit_on_end: true } },
    ...(seed && { [SEED]: { command: `${timeoutCommand()} --kill-after=30s 5m bash ${script(SEED, seed)} > '${logOf(SEED)}' 2>&1` } }),
    ...Object.fromEntries(apps.map((app, at) => [app.name, {
      command: `bash ${script(`app-${app.name}`, app.start)} > '${logOf(app.name)}' 2>&1`,
      environment: [`PORT=${app.port}`],
      depends_on: after(at),
      // One failed probe says the app is down; so many in a row would have process-compose stop it.
      readiness_probe: { exec: { command: `bash ${ready} 'http://localhost:${app.port}${app.ready}'` }, period_seconds: 1, timeout_seconds: 12, failure_threshold: 100_000 },
      // To its whole process group; emulators save their data before they end.
      shutdown: { signal: 15, timeout_seconds: 30 },
    }])),
  };
  const config = join(RUNTIME_DIR(), 'process-compose.json');
  writeFileSync(config, JSON.stringify({ version: '0.5', processes }, null, 2));
  for (const name of [SEED, ...apps.map(app => app.name)]) rmSync(logOf(name), { force: true });
  keepStart({ settings, commit: headCommit(), apps: apps.map(({ name, port }) => ({ name, url: `http://localhost:${port}` })) });
  const up = spawnSync('process-compose', ['up', '--detached', '--disable-dotenv', '--no-watch', '--use-uds', '--unix-socket', SOCKET(), '--log-file', join(RUNTIME_DIR(), 'process-compose.log'), '--config', config], {
    encoding: 'utf8',
    env: { ...process.env, EW_RUN_PID: String(process.ppid) },
  });
  return up.status === 0 ? null : { problem: 'environment', error: `process-compose did not start: ${(up.stderr || up.stdout).trim().slice(-1000)}` };
}

/** Waits until every app the last start began answers; a failure stops them all and says whose it is. */
export async function awaitApps(deadline: number): Promise<Started> {
  const start = lastStart();
  const apps = start?.apps ?? [];
  const redact = redactor(start?.settings.login ?? '');
  const failed = (problem: Problem['problem'], what: string, name: string): Problem => {
    const log = existsSync(logOf(name)) ? redact(readFileSync(logOf(name), 'utf8')).slice(-3000) : '';
    stopApp();
    return { problem, error: `${what} Its log ends with:\n${log}` };
  };
  while (true) {
    const now = new Map(processes().map(each => [each.name, each]));
    const seed = now.get(SEED);
    if (seed && !seed.is_running && seed.exit_code !== 0) return failed('environment', `qa_seed_command failed (exit ${seed.exit_code}).`, SEED);
    if (apps.length && apps.every(app => now.get(app.name)?.is_ready === 'Ready')) return { apps };
    const ended = apps.find(app => now.get(app.name)?.status === 'Completed' || !now.has(app.name));
    if (ended) return failed('app-failed', `${ended.name} stopped (exit ${now.get(ended.name)?.exit_code ?? 'unknown'}) before it answered at ${ended.url}.`, ended.name);
    const slow = apps.find(app => now.get(app.name)?.is_ready !== 'Ready');
    if (Date.now() > deadline) return failed('app-failed', `${slow?.name} did not answer at ${slow?.url} in time.`, slow?.name ?? '');
    await Bun.sleep(500);
  }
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

/** The started apps that do not run or no longer answer (a refused connection or a 5xx), by name. */
export function appsDown(): string[] {
  const now = processes();
  return (lastStart()?.apps ?? []).map(app => app.name).filter(name => !now.some(each => each.name === name && each.is_running && each.is_ready === 'Ready'));
}

/** A start command that builds serves what it built, not what the code has become since. */
const servesBuild = (app: App) => /\bbuild\b/.test(app.start);
/**
 * The apps for a round of QA. Those the last start began are taken when they are what the round needs
 * and no code has changed since, if one of them serves a build or a seed made their data; otherwise
 * all start again. QA begins them while the last pull request is reviewed.
 */
export async function readyApps(settings: Settings, deadline: number): Promise<Started> {
  const configured = configuredApps(settings);
  const start = lastStart();
  if (typeof configured !== 'string' && start && processes().length) {
    const needed = appsForChange(configured, settings.base);
    const apps = start.apps.filter(({ name }) => needed.some(app => app.name === name));
    if (apps.length === needed.length && (start.commit === headCommit() || !(settings.seed.trim() || needed.some(servesBuild)))) {
      const started = await awaitApps(deadline);
      if ('apps' in started) {
        keepStart({ ...start, settings, apps });
        return { apps };
      }
    }
  }
  return (await startApps(settings)) ?? awaitApps(deadline);
}
/** Whether the checkout has apps running or starting. */
export const appsBegun = () => processes().length > 0;

/**
 * Stops the apps of this checkout, a cancelled run's included, and returns once they have ended, so
 * their ports are free for the next start; removes the testers' MCP configs.
 */
export function stopApp() {
  for (let lane = 1; lane <= MAX_LANES; lane += 1) rmSync(mcpFile(lane), { force: true });
  if (!existsSync(SOCKET())) return;
  compose('down');
  rmSync(SOCKET(), { force: true });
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
