// Starts the project's app for blind QA and wires the QA agent's only tools: runs
// qa_start_command on a free $PORT in its own process group, waits until qa_ready_path answers,
// and writes the Playwright MCP config the QA node loads. The QA agent gets browser tools only,
// so it cannot read the code it is testing. finish.ts stops the app. A start that fails is a QA
// result, not a node failure: the verdict decides whether the code or the machine is at fault.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { MCP_FILE, stopApp } from '../../.shared/qa-app.ts';

const READY_TIMEOUT_MS = 5 * 60_000;
const dir = join(process.env.ARTIFACTS_DIR ?? '', 'qa');
const pidFile = join(dir, 'app.pid');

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

async function start() {
  const command = input('command').trim();
  const scenarios = existsSync(join(dir, 'scenarios.md')) ? readFileSync(join(dir, 'scenarios.md'), 'utf8').trim() : '';
  if (!command) return emit({ url: '', scenarios, problem: 'not-configured', error: '' });
  if (!scenarios) return emit({ url: '', scenarios, problem: 'no-scenarios', error: '' });

  const mcp = Bun.which('playwright-mcp');
  if (!mcp) return emit({ url: '', scenarios, problem: 'tool-missing', error: 'playwright-mcp is not installed on this machine: run toolchain/setup.sh' });
  // Archon does not end processes a finished node left behind, so the app ends itself after two
  // hours even if the run is cancelled before the stop step.
  const guard = Bun.which('timeout') ?? Bun.which('gtimeout');
  if (!guard) return emit({ url: '', scenarios, problem: 'tool-missing', error: 'timeout (GNU coreutils) is not installed on this machine: run toolchain/setup.sh' });

  // Each round's evidence stands alone: an earlier round's recordings move aside.
  const earlier = readdirSync(dir).filter(f => /\.(webm|mp4|png|yml)$/.test(f));
  if (earlier.length) {
    const aside = join(dir, 'earlier', String(Date.now()));
    mkdirSync(aside, { recursive: true });
    for (const file of earlier) renameSync(join(dir, file), join(aside, file));
  }
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const log = openSync(join(dir, 'app.log'), 'a');
  stopApp();
  const child = spawn(guard, ['--kill-after=30s', '2h', 'bash', '-lc', command], {
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, PORT: String(port) },
  });
  child.unref();
  writeFileSync(pidFile, String(child.pid));

  const ready = `${url}${input('ready_path') || '/'}`;
  const deadline = Date.now() + READY_TIMEOUT_MS;
  let up = false;
  while (!up && Date.now() < deadline) {
    try {
      up = (await fetch(ready)).status < 500;
    } catch {
      await Bun.sleep(1000);
    }
  }
  if (!up) {
    stopApp();
    const log = readFileSync(join(dir, 'app.log'), 'utf8').slice(-3000);
    return emit({ url: '', scenarios, problem: 'app-failed', error: `The app did not answer at ${ready} within ${READY_TIMEOUT_MS / 1000}s. Its log ends with:\n${log}` });
  }

  const config = join(dir, 'playwright.json');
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
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: { playwright: { command: mcp, args: ['--config', config] } } }));
  emit({ url, scenarios, problem: '', error: '' });
}

await start();
