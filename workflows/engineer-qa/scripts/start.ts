// Starts the project's apps for blind QA and wires the QA agent's only tools. The apps come from
// qa_apps (several apps: only those whose paths the change touches, or every app when it touches
// none of them) or from qa_start_command (one app). Each runs on a free $PORT in its own process
// group until its ready path answers. The Playwright MCP config the QA node loads gives the agent
// browser tools only, so it cannot read the code it is testing. The stop step ends the apps. A
// start that fails is a QA result, not a node failure: the verdict decides who is at fault.
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { MCP_FILE, PIDS_FILE, stopApp } from '../../.shared/qa-app.ts';

type App = { name: string; paths: string[]; start: string; ready: string };

const READY_TIMEOUT_MS = 5 * 60_000;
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

async function startApp(app: App, guard: string): Promise<{ url: string } | { error: string }> {
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const logFile = join(dir, `app-${app.name}.log`);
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
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(ready)).status < 500) return { url };
    } catch {
      await Bun.sleep(1000);
    }
  }
  return { error: `${app.name} did not answer at ${ready} within ${READY_TIMEOUT_MS / 1000}s. Its log ends with:\n${readFileSync(logFile, 'utf8').slice(-3000)}` };
}

/** Browser servers for the QA agent, one per device: `playwright` (desktop), `playwright-mobile`. */
function browsers(mcp: string, config: string): Record<string, { command: string; args: string[] }> | string {
  const devices = input('devices').split(',').map(d => d.trim()).filter(Boolean);
  const unknown = devices.filter(d => d !== 'desktop' && d !== 'mobile');
  if (devices.length === 0 || unknown.length) return `qa_devices must list desktop, mobile or both, not "${input('devices')}"`;
  return Object.fromEntries(devices.map(d => (d === 'desktop'
    ? ['playwright', { command: mcp, args: ['--config', config] }]
    : ['playwright-mobile', { command: mcp, args: ['--config', config, '--mobile'] }])));
}

async function start() {
  const scenarios = existsSync(join(dir, 'scenarios.md')) ? readFileSync(join(dir, 'scenarios.md'), 'utf8').trim() : '';
  const apps = configuredApps();
  if (typeof apps === 'string') return emit({ apps: '', devices: '', scenarios, problem: 'not-configured', error: apps });
  if (apps.length === 0) return emit({ apps: '', devices: '', scenarios, problem: 'not-configured', error: 'Set qa_start_command, or qa_apps for several apps.' });
  if (!scenarios) return emit({ apps: '', devices: '', scenarios, problem: 'no-scenarios', error: '' });

  const mcp = Bun.which('playwright-mcp');
  if (!mcp) return emit({ apps: '', devices: '', scenarios, problem: 'tool-missing', error: 'playwright-mcp is not installed on this machine: run toolchain/setup.sh' });
  const config = join(dir, 'playwright.json');
  const servers = browsers(mcp, config);
  if (typeof servers === 'string') return emit({ apps: '', devices: '', scenarios, problem: 'not-configured', error: servers });
  // Archon does not end processes a finished node left behind, so each app ends itself after two
  // hours even if the run is cancelled before the stop step.
  const guard = Bun.which('timeout') ?? Bun.which('gtimeout');
  if (!guard) return emit({ apps: '', devices: '', scenarios, problem: 'tool-missing', error: 'timeout (GNU coreutils) is not installed on this machine: run toolchain/setup.sh' });

  // Each round's evidence stands alone: an earlier round's recordings move aside.
  const earlier = readdirSync(dir).filter(f => /\.(webm|mp4|png|yml)$/.test(f));
  if (earlier.length) {
    const aside = join(dir, 'earlier', String(Date.now()));
    mkdirSync(aside, { recursive: true });
    for (const file of earlier) renameSync(join(dir, file), join(aside, file));
  }
  stopApp();
  const running: string[] = [];
  for (const app of appsForChange(apps)) {
    const started = await startApp(app, guard);
    if ('error' in started) {
      stopApp();
      return emit({ apps: '', devices: '', scenarios, problem: 'app-failed', error: started.error });
    }
    running.push(apps.length === 1 ? started.url : `${app.name}: ${started.url}`);
  }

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
  }));
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: servers }));
  emit({ apps: running.join('\n'), devices: Object.keys(servers).map(s => (s === 'playwright' ? 'desktop' : 'mobile')).join(','), scenarios, problem: '', error: '' });
}

await start();
