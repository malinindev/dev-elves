// Walks the QA tester's whole path once before a run starts, without a model, through the tool the
// tester gets (Playwright's test MCP server behind qa-tool-guard, with its workspace): the apps
// start and the users sign in, the tester's page opens signed in, a file goes in through a file
// chooser, a test is written with generator_write_test and replays with Playwright's runner. A
// break anywhere on that path would leave every scenario unchecked, so it stops the run before
// it starts instead.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { qaUsers, runTests, type Settings, signIn, startApps, stopApp, testerServer, toolErrorsFile, writeTestProject } from './qa-app.ts';
import { resetQaFiles, stageFixtures } from './qa-env.ts';

const LABEL = 'ew tester check';
const CALL_MS = 120_000;
const TEST = 'tests/ew-tester-check.spec.ts';

type Reply = { result?: { content?: { text?: string }[]; isError?: boolean }; error?: { message?: string } };

/** An MCP client of the tester's tool, as Claude Code is: it offers its working folder as the workspace. */
function client(server: ChildProcess) {
  const waiting = new Map<number, (reply: Reply) => void>();
  let buffer = '';
  let id = 0;
  const send = (message: object) => server.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  server.stdout?.setEncoding('utf8');
  server.stdout?.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      let message: { id?: number; method?: string } & Reply;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.method === 'roots/list') send({ id: message.id, result: { roots: [{ uri: pathToFileURL(process.cwd()).href, name: 'checkout' }] } });
      else if (message.id !== undefined) waiting.get(message.id)?.(message);
    }
  });
  const stopped = new Promise<Reply>(resolve => {
    server.on('exit', code => resolve({ error: { message: `the tool exited (${code})` } }));
    server.on('error', error => resolve({ error: { message: `the tool did not start: ${error.message}` } }));
  });
  const request = (method: string, params: object) => {
    id += 1;
    const own = id;
    const reply = new Promise<Reply>(resolve => waiting.set(own, resolve));
    const late = new Promise<Reply>(resolve => setTimeout(() => resolve({ error: { message: `no answer in ${CALL_MS / 1000} s` } }), CALL_MS).unref());
    send({ id: own, method, params });
    return Promise.race([reply, stopped, late]);
  };
  /** The tool's text, or an error that names the step and what it answered. */
  const tool = async (step: string, name: string, args: object): Promise<string> => {
    const reply = await request('tools/call', { name, arguments: { intent: LABEL, ...args } });
    const text = (reply.result?.content ?? []).map(part => part.text ?? '').join('\n');
    if (reply.error || reply.result?.isError) throw new Error(`${step} (${name}): ${(reply.error?.message ?? text).trim().slice(0, 800)}`);
    return text;
  };
  const open = async () => {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { roots: {} }, clientInfo: { name: 'engineering-workflows', version: '1' } });
    send({ method: 'notifications/initialized' });
  };
  return { open, tool };
}

/** The test the check writes and replays: the start page, signed in, for each user. */
function checkTest(second: boolean): string {
  const users = second ? '{ page, secondPage }' : '{ page }';
  const visit = (page: string) => `  await ${page}.goto('/');\n  await expect(${page}.locator('body')).toBeAttached();\n`;
  return `import { test, expect } from 'ew-qa';\n\ntest('${LABEL}', async (${users}) => {\n${visit('page')}${second ? visit('secondPage') : ''}});\n`;
}

/** What breaks the tester's path; `inApp` when it broke before the tool: the apps did not start or a user did not sign in. */
export type PathProblem = { problem: string; inApp: boolean };

/**
 * What breaks the tester's path, or undefined. `fixture` is a file of qa_fixtures to add (the
 * check writes one of its own when there is none), `project` a folder for the check's own QA
 * project, `guard` the path of qa-tool-guard.
 */
export async function testerPathProblem(settings: Settings, playwright: string, fixture: string | undefined, project: string, guard: string): Promise<PathProblem | undefined> {
  const users = qaUsers(settings.users);
  if (typeof users === 'string') return { problem: users, inApp: false };
  let server: ChildProcess | undefined;
  try {
    // Staged before the seed and the apps run, as QA does: they could change the fixture.
    rmSync(project, { recursive: true, force: true });
    const files = resetQaFiles(project);
    const file = fixture ? stageFixtures([fixture], files)[0] : join(files, 'upload-check.txt');
    if (!fixture) await Bun.write(file, 'upload check\n');
    const started = await startApps(settings, Date.now() + 15 * 60_000, false);
    // The apps or the seed failing may be the checkout's code; a missing tool or wrong settings are not.
    if ('problem' in started) return { problem: `The apps did not start for the check (${started.problem}): ${started.error.slice(-1500)}`, inApp: started.problem === 'app-failed' || started.problem === 'environment' };
    const second = Boolean(settings.login.trim()) && users[0]?.length === 2;
    writeTestProject(started.apps, false, settings.login, playwright, second, project);
    // Every lane's accounts sign in; the path is walked in the first lane, as the others are the same.
    const { error: signInError, lanes } = signIn(settings.login, settings.users, project);
    if (signInError) return { problem: signInError, inApp: true };
    const [sessions] = lanes;
    mkdirSync(dirname(toolErrorsFile(1, project)), { recursive: true });
    const { command, args } = testerServer(project, sessions, settings.login, playwright, guard);
    server = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    const tool = client(server);
    await tool.open();
    const plan = 'Check that the tester can open the app, add a file and write a test.';
    if (second) await tool.tool('the second user\'s page', 'generator_setup_page', { plan, project: 'desktop', seedFile: 'tests/seed-second-user.spec.ts' });
    await tool.tool("the tester's page", 'generator_setup_page', { plan, project: 'desktop', seedFile: 'tests/seed.spec.ts' });
    // A file chooser of the check's own, on a blank tab, so nothing the app shows (a modal dialog) can cover it.
    await tool.tool('a new tab', 'browser_tabs', { action: 'new' });
    await tool.tool('a file chooser', 'browser_evaluate', {
      function: `() => { const input = document.createElement('input'); input.type = 'file'; input.setAttribute('aria-label', '${LABEL}'); document.body.append(input); }`,
    });
    await tool.tool('a click', 'browser_click', { element: LABEL, target: `input[aria-label="${LABEL}"]` });
    await tool.tool('adding a file', 'browser_file_upload', { paths: [file] });
    const count = await tool.tool('adding a file', 'browser_evaluate', { function: `() => document.querySelector('input[aria-label="${LABEL}"]').files.length` });
    if (!/### Result\s+1\b/.test(count)) return { problem: `The tester's browser tool did not add ${file}: the file chooser took no file.`, inApp: false };
    await tool.tool('the recording', 'generator_read_log', {});
    await tool.tool('writing the test', 'generator_write_test', { fileName: TEST, code: checkTest(second) });
    server.kill('SIGTERM');
    const { results, error } = await runTests([TEST], false, 'check-results', settings.login, sessions, project);
    const result = results[0];
    if (!result) return { problem: `The recorded test did not replay: ${error.slice(-1500)}`, inApp: false };
    if (result.status !== 'passed') return { problem: `The recorded test failed when replayed without the tester: ${result.error.slice(0, 1500)}`, inApp: false };
    return undefined;
  } catch (error) {
    return { problem: `The tester's path broke at ${error instanceof Error ? error.message : String(error)}`, inApp: false };
  } finally {
    server?.kill('SIGKILL');
    stopApp();
  }
}
