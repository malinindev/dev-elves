// Tries the tester's file upload before a run starts: Playwright's test MCP server reads files only
// from its client's workspace, so a file the pack hands the tester from anywhere else is refused,
// and every scenario that adds a file is blocked. The check goes through the same server, with the
// same workspace (the run's checkout), as the tester does.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const LABEL = 'ew upload check';
const TIMEOUT_MS = 90_000;

type Reply = { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };

/** A Playwright project whose seed opens a page with only a file input; no app is needed. */
function writeProject(project: string, playwright: string) {
  mkdirSync(join(project, 'tests'), { recursive: true });
  mkdirSync(join(project, 'node_modules'), { recursive: true });
  for (const name of ['playwright', 'playwright-core']) {
    const target = name === 'playwright' ? playwright : [join(playwright, '..', 'playwright-core'), join(playwright, 'node_modules', 'playwright-core')].find(existsSync) ?? '';
    try {
      symlinkSync(target, join(project, 'node_modules', name));
    } catch {}
  }
  writeFileSync(join(project, 'playwright.config.mjs'), `export default { testDir: './tests', outputDir: './results', workers: 1, use: { headless: true } };\n`);
  writeFileSync(join(project, 'tests', 'seed.spec.ts'), `import { test } from 'playwright/test';\n\ntest('seed', async ({ page }) => {\n  await page.setContent('<input type="file" aria-label="${LABEL}">');\n});\n`);
}

/**
 * What keeps the tester from adding `file`, or '' when its browser tool takes it. `project` is a
 * scratch folder for the check's own Playwright project.
 */
export async function uploadProblem(file: string, playwright: string, project: string): Promise<string> {
  writeProject(project, playwright);
  const server = spawn('node', [join(playwright, 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs'], { cwd: project, stdio: ['pipe', 'pipe', 'ignore'], detached: true });
  const waiting = new Map<number, (reply: Reply) => void>();
  let buffer = '';
  let id = 0;
  const send = (message: object) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  server.stdout.on('data', chunk => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      if (!line) continue;
      let message: { id?: number; method?: string } & Reply;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      // The workspace the tester's client (Claude Code, run in the checkout) gives the server.
      if (message.method === 'roots/list') send({ id: message.id, result: { roots: [{ uri: pathToFileURL(process.cwd()).href, name: 'checkout' }] } });
      else if (message.id !== undefined && waiting.has(message.id)) waiting.get(message.id)?.(message);
    }
  });
  const exited = new Promise<Reply>(resolve => {
    server.on('exit', code => resolve({ error: { message: `the server exited (${code})` } }));
    server.on('error', error => resolve({ error: { message: `the server did not start: ${error.message}` } }));
  });
  const request = (method: string, params: object) => {
    id += 1;
    const own = id;
    const reply = new Promise<Reply>(resolve => waiting.set(own, resolve));
    send({ id: own, method, params });
    return Promise.race([reply, exited]);
  };
  /** The tool's text, or an error that names what failed. */
  const tool = async (name: string, args: object): Promise<string> => {
    const reply = await request('tools/call', { name, arguments: { intent: 'check that the tester can add a file', ...args } });
    const text = (reply.result?.content ?? []).map(part => part.text ?? '').join('\n');
    if (reply.error || reply.result?.isError) throw new Error(`${name}: ${(reply.error?.message ?? text).trim().slice(0, 600)}`);
    return text;
  };
  const check = async () => {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { roots: {} }, clientInfo: { name: 'engineering-workflows', version: '1' } });
    send({ method: 'notifications/initialized' });
    await tool('generator_setup_page', { plan: 'Add a file through the file chooser.' });
    await tool('browser_click', { element: LABEL, target: `input[aria-label="${LABEL}"]` });
    await tool('browser_file_upload', { paths: [file] });
    const count = await tool('browser_evaluate', { function: `() => document.querySelector('input[aria-label="${LABEL}"]').files.length` });
    if (!/### Result\s+1\b/.test(count)) throw new Error('the file chooser took no file');
    return '';
  };
  const timeout = new Promise<string>(resolve => setTimeout(() => resolve(`no answer in ${TIMEOUT_MS / 1000} s`), TIMEOUT_MS).unref());
  try {
    const problem = await Promise.race([check(), timeout]);
    return problem && `The tester's browser tool could not add ${file}: ${problem}`;
  } catch (error) {
    return `The tester's browser tool could not add ${file}: ${error instanceof Error ? error.message : String(error)}`;
  } finally {
    try {
      process.kill(-Number(server.pid), 'SIGKILL');
    } catch {}
  }
}
