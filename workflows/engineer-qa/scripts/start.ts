// Starts the project's apps for blind QA and wires the QA agent's only tools. The apps come from
// qa_apps (several apps: only those whose paths the change touches, or every app when it touches
// none of them) or from qa_start_command (one app); qa_seed_command makes the scenarios' data
// first. Each runs on a free $PORT in its own process group until its ready path answers. The
// Playwright MCP config the QA node loads gives the agent browser tools only, so it cannot read the
// code it is testing; it signs in by qa_login and adds the files of qa_fixtures. The stop step ends
// the apps. A start that fails is a QA result, not a node failure: the verdict decides who is at
// fault. A sign-in variable, a fixture folder or seed data that is missing is the environment's.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { emit, input } from 'archon:script';
import { CONFIG_DIR_FILE, CONFIG_DIR_PREFIX, MCP_FILE, PIDS_FILE, RUNTIME_DIR, stopApp } from '../../.shared/qa-app.ts';
import { fixtureFiles, loginSecrets, loginText } from '../../.shared/qa-env.ts';
import { SCENARIO_FILES } from '../../.shared/saved-validation.ts';

type App = { name: string; paths: string[]; start: string; ready: string };

const READY_TIMEOUT_MS = 5 * 60_000;
// The step's own limit, under Archon's 30 minutes for it: room to stop the apps and say why.
const DEADLINE = Date.now() + 25 * 60_000;
const dir = join(process.env.ARTIFACTS_DIR ?? '', 'qa');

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

/** The configured apps, or a message saying what is wrong with qa_apps. */
function configuredApps(): App[] | string {
  const list = input('apps').trim();
  if (!list) {
    const start = input('command').trim();
    return start ? [{ name: 'app', paths: [], start, ready: input('ready_path') || '/' }] : [];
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
function appsForChange(apps: App[]): App[] {
  const changed = execFileSync('git', ['diff', '--name-only', input('base'), 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const touched = apps.filter(app => app.paths.some(path => changed.some(file => file.startsWith(path))));
  return touched.length ? touched : apps;
}

async function startApp(app: App, guard: string, deadline: number, redacted: (text: string) => string): Promise<{ url: string } | { error: string }> {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const logFile = join(RUNTIME_DIR(), `app-${app.name}.log`);
  const log = openSync(logFile, 'a');
  // In the run's environment, as the project's checks run (.shared/run-checks.ts).
  const child = spawn(guard, ['--kill-after=30s', '2h', 'bash', '-c', app.start], {
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, PORT: String(port) },
  });
  child.unref();
  appendFileSync(PIDS_FILE(), `${child.pid}\n`);

  const ready = `${url}${app.ready}`;
  const until = Math.min(Date.now() + READY_TIMEOUT_MS, deadline);
  while (Date.now() < until) {
    try {
      if ((await fetch(ready, { signal: AbortSignal.timeout(Math.max(1000, Math.min(10_000, until - Date.now()))) })).status < 500) return { url };
    } catch {
      await Bun.sleep(1000);
    }
  }
  return { error: `${app.name} did not answer at ${ready} within ${READY_TIMEOUT_MS / 1000}s, or before the QA start step ran out of time. Its log ends with:\n${redacted(readFileSync(logFile, 'utf8')).slice(-3000)}` };
}

/**
 * Browser servers for the QA agent, one per device: `playwright` (desktop), `playwright-mobile`.
 * Each starts in `files`, its only workspace root: a file it may upload is a copy there (or its own
 * output in the QA folder), never the code under test or the config that holds the secrets.
 */
function browsers(devices: string[], mcp: string, config: string, files: string): Record<string, { command: string; args: string[] }> {
  const server = (...extra: string[]) => ({ command: 'sh', args: ['-c', 'cd "$1" && shift && exec "$@"', 'sh', files, mcp, '--config', config, '--ignore-roots', ...extra] });
  return Object.fromEntries(devices.map(d => (d === 'desktop' ? ['playwright', server()] : ['playwright-mobile', server('--mobile')])));
}

/** The devices of qa_devices, or what is wrong with it. */
function deviceList(): string[] | string {
  const devices = input('devices').split(',').map(d => d.trim()).filter(Boolean);
  const unknown = devices.filter(d => d !== 'desktop' && d !== 'mobile');
  return devices.length === 0 || unknown.length ? `qa_devices must list desktop, mobile or both, not "${input('devices')}"` : devices;
}

/** Copies the fixture files into `<files>/repo/`, under their paths in the repository; returns the copies. */
function stageFixtures(fixtures: string[], files: string): string[] {
  rmSync(files, { recursive: true, force: true });
  mkdirSync(files, { recursive: true });
  return fixtures.map(file => {
    if (!lstatSync(file).isFile()) throw new Error(`${file} is no longer a plain file`);
    const copy = join(files, 'repo', relative(process.cwd(), file));
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(file, copy);
    return copy;
  });
}

/**
 * Writes the text files the scenarios add, exactly as the plan gives them, to
 * `<files>/scenarios/<ID>/<name>`; returns their paths, and a line for each one left out: a name
 * that is a path rather than a file name, or a scenario's second file of the same name.
 */
function stageScenarioFiles(files: string): string[] {
  const listed = join(process.env.ARTIFACTS_DIR ?? '', SCENARIO_FILES);
  if (!existsSync(listed)) return [];
  const written = new Set<string>();
  return (JSON.parse(readFileSync(listed, 'utf8')) as { scenario: string; name: string; content: string }[]).map(f => {
    const scenario = f.scenario.replace(/[^\w.-]/g, '_');
    const file = join(files, 'scenarios', scenario, f.name);
    if (!f.name || f.name === '.' || f.name === '..' || /[/\\\0]/.test(f.name)) return `(left out: "${f.name}" of ${f.scenario}, which is not a file name)`;
    if (written.has(file)) return `(left out: a second "${f.name}" of ${f.scenario})`;
    written.add(file);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, f.content);
    return file;
  });
}

/** The text with each secret's value replaced by its name. */
const redact = (text: string, secrets: Record<string, string>) => Object.entries(secrets).reduce((out, [name, value]) => out.replaceAll(value, `<secret ${name}>`), text);

async function start() {
  // Until this round tests the code, no recording here is evidence of it.
  rmSync(join(dir, 'tested-tree'), { force: true });
  const scenarios = existsSync(join(dir, 'scenarios.md')) ? readFileSync(join(dir, 'scenarios.md'), 'utf8').trim() : '';
  const fail = (problem: string, error: string) => emit({ apps: '', devices: '', scenarios, login: '', fixtures: '', problem, error });
  const apps = configuredApps();
  if (typeof apps === 'string') return fail('not-configured', apps);
  if (apps.length === 0) return fail('not-configured', 'Set qa_start_command, or qa_apps for several apps.');
  if (!scenarios) return fail('no-scenarios', '');

  const mcp = Bun.which('playwright-mcp');
  if (!mcp) return fail('tool-missing', 'playwright-mcp is not installed on this machine: run toolchain/setup.sh');
  const devices = deviceList();
  if (typeof devices === 'string') return fail('not-configured', devices);
  // Archon does not end processes a finished node left behind, so each app ends itself after two
  // hours even if the run is cancelled before the stop step.
  const guard = Bun.which('timeout') ?? Bun.which('gtimeout');
  if (!guard) return fail('tool-missing', 'timeout (GNU coreutils) is not installed on this machine: run toolchain/setup.sh');

  // What the tester signs in with and the files it adds: what is missing is the environment's fault.
  const login = input('login').trim();
  const { secrets, missing } = loginSecrets(login);
  if (missing.length) return fail('environment', `qa_login names ${missing.join(', ')}, which the run's environment does not set: add them to the repository's .archon/.env or ~/.archon/.env.`);
  const fixtures = fixtureFiles(input('fixtures'));
  if (fixtures.problems.length) return fail('environment', `qa_fixtures: ${fixtures.problems.join(' ')}`);
  // Copied now, before the seed and the apps run and could change them.
  const files = join(dir, 'files');
  let staged: string[];
  try {
    staged = [...stageFixtures(fixtures.files, files), ...stageScenarioFiles(files)];
  } catch (error) {
    return fail('environment', `The files for QA could not be copied: ${error instanceof Error ? error.message : String(error)}`);
  }

  // The code this round tests: delivery attaches its recordings only to that code.
  writeFileSync(join(dir, 'tested-tree'), execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim());
  // Each round's evidence stands alone: an earlier round's recordings move aside.
  const earlier = readdirSync(dir).filter(f => /\.(webm|mp4|png|yml)$/.test(f));
  if (earlier.length) {
    const aside = join(dir, 'earlier', String(Date.now()));
    mkdirSync(aside, { recursive: true });
    for (const file of earlier) renameSync(join(dir, file), join(aside, file));
  }
  stopApp();
  mkdirSync(RUNTIME_DIR(), { recursive: true });
  // The data the scenarios need, made again each round, so a retry starts from a known state.
  const seed = input('seed').trim();
  if (seed) {
    const seeded = spawnSync(guard, ['--kill-after=30s', '5m', 'bash', '-c', seed], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const log = redact(`${seeded.stdout ?? ''}${seeded.stderr ?? ''}`, secrets);
    writeFileSync(join(RUNTIME_DIR(), 'seed.log'), log);
    if (seeded.status !== 0) return fail('environment', `qa_seed_command failed (exit ${seeded.status ?? seeded.signal}). Its log ends with:\n${log.slice(-3000)}`);
  }
  const running: string[] = [];
  for (const app of appsForChange(apps)) {
    const started = await startApp(app, guard, DEADLINE, text => redact(text, secrets));
    if ('error' in started) {
      stopApp();
      return fail('app-failed', started.error);
    }
    running.push(apps.length === 1 ? started.url : `${app.name}: ${started.url}`);
  }

  // The browser's config holds the sign-in secrets: the tester types a name, the browser fills in
  // the value, and its answers show the name instead. The config lives outside the artifacts and
  // the files the browser may upload, readable by the owner alone, and the stop step deletes it.
  const configDir = mkdtempSync(join(tmpdir(), CONFIG_DIR_PREFIX));
  writeFileSync(CONFIG_DIR_FILE(), configDir);
  // Gone after two hours, as the apps are, even when the run is cancelled before the stop step,
  // which otherwise removes it and ends this timer with the apps.
  const timer = spawn('sh', ['-c', 'sleep 7200; [ -d "$1" ] && [ ! -L "$1" ] && [ -O "$1" ] && rm -f "$1/playwright.json" && rmdir "$1"', 'sh', configDir], { detached: true, stdio: 'ignore' });
  timer.unref();
  appendFileSync(PIDS_FILE(), `${timer.pid}\n`);
  const config = join(configDir, 'playwright.json');
  const servers = browsers(devices, mcp, config, files);
  writeFileSync(config, JSON.stringify({
    // A tester can use the clipboard; headless Chromium refuses it unless granted.
    browser: {
      browserName: 'chromium',
      isolated: true,
      launchOptions: { headless: true },
      contextOptions: { permissions: ['clipboard-read', 'clipboard-write'] },
    },
    capabilities: ['core', 'devtools'],
    outputDir: dir,
    imageResponses: 'omit',
    ...(Object.keys(secrets).length ? { secrets } : {}),
  }), { mode: 0o600 });
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: servers }));
  emit({
    apps: running.join('\n'),
    devices: Object.keys(servers).map(s => (s === 'playwright' ? 'desktop' : 'mobile')).join(','),
    scenarios,
    login: loginText(login),
    fixtures: [...staged, ...(fixtures.truncated ? [`(only the first ${fixtures.files.length} files of qa_fixtures)`] : [])].join('\n'),
    problem: '',
    error: '',
  });
}

await start();
