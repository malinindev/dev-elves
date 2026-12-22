import { describe, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ownCode } from '../workflows/.shared/qa-guard-tools.ts';
import { runTests, type Settings, signIn, writeTestProject } from '../workflows/.shared/qa-app.ts';
import { testerPathProblem } from '../workflows/.shared/qa-tester-check.ts';
import { fakePlaywright, PACK, scratch } from './helpers.ts';

/** An MCP client of the tester's browser tool over stdio, which gives its workspace when asked. */
type Reply = { result?: { content?: { text?: string }[]; isError?: boolean; tools?: { name: string }[] } };
function mcpClient(command: string[], root: string, env: Record<string, string> = {}) {
  const child = spawn(command[0], command.slice(1), { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, ...env } });
  const waiting = new Map<number, (reply: Reply) => void>();
  let buffer = '';
  let next = 0;
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      if (message.method === 'roots/list') send({ id: message.id, result: { roots: [{ uri: pathToFileURL(root).href }] } });
      else waiting.get(message.id)?.(message);
    }
  });
  const request = (method: string, params: object) => {
    next += 1;
    const id = next;
    const reply = new Promise<Reply>(resolve => waiting.set(id, resolve));
    send({ id, method, params });
    return reply;
  };
  const call = async (name: string, args: object) => {
    const reply = await request('tools/call', { name, arguments: { intent: 'check', ...args } });
    return { error: Boolean(reply.result?.isError), text: (reply.result?.content ?? []).map(part => part.text ?? '').join('\n') };
  };
  const list = async () => {
    const reply = await request('tools/list', {});
    return (reply.result?.tools ?? []).map(tool => tool.name);
  };
  const open = async () => {
    await request('initialize', { protocolVersion: '2025-06-18', capabilities: { roots: {} }, clientInfo: { name: 'test', version: '1' } });
    send({ method: 'notifications/initialized' });
  };
  const exited = new Promise(resolve => child.on('exit', resolve));
  /** Cancels the last request sent, as a client that gave up on it does. */
  const cancel = () => send({ method: 'notifications/cancelled', params: { requestId: next } });
  return { open, call, list, cancel, close: () => { child.stdin.end(); return exited; } };
}

describe("the tester's path, walked before a run", () => {
  // Playwright's own test MCP server where this machine has it, with a real app and browser; else the stand-in.
  const installed = Bun.which('playwright-mcp');
  const real = installed ? [join(dirname(realpathSync(installed)), 'node_modules', 'playwright')].find(dir => existsSync(join(dir, 'cli.js'))) : undefined;
  /** An app that signs in by a link, `/sign-in?user=<name>`, and shows who is signed in. */
  const app = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: r => { const u = new URL(r.url); if (u.pathname === "/sign-in") return new Response("", { status: 302, headers: { location: "/", "set-cookie": "user=" + u.searchParams.get("user") + "; Path=/" } }); const user = (r.headers.get("cookie") ?? "").match(/user=([^;]*)/)?.[1] ?? "guest"; return new Response("<h1>Signed in as " + user + "</h1>", { headers: { "content-type": "text/html" } }); } })'`;
  const login = "await page.goto('/sign-in?user=' + (process.env.EW_QA_USER || 'qa'));\nawait expect(page.getByRole('heading')).not.toHaveText('Signed in as guest');";
  function walk(playwright: string, settings: Partial<Settings> = {}, fixture = true) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    writeFileSync(join(dir, 'bill.csv'), 'item,amount\n');
    const here = process.cwd();
    const artifacts = process.env.ARTIFACTS_DIR;
    process.chdir(dir);
    process.env.ARTIFACTS_DIR = join(dir, 'artifacts');
    const all: Settings = { apps: '', command: app, ready_path: '/', seed: '', base: 'HEAD', login, users: '', ...settings };
    const project = join(dir, 'artifacts', 'qa-runtime', 'tester-check');
    const done = testerPathProblem(all, playwright, fixture ? join(dir, 'bill.csv') : undefined, project, join(PACK, '.shared', 'qa-tool-guard.ts'));
    return done.finally(() => {
      process.chdir(here);
      process.env.ARTIFACTS_DIR = artifacts;
    }).then(problem => ({ problem, dir, project }));
  }
  test.skipIf(!real)("Playwright: a recorded test has the second user's page and a slow network", async () => {
    const dir = scratch();
    // In a process of its own: the sign-in and the replay below wait for their runner synchronously.
    const appFile = join(dir, 'app.ts');
    writeFileSync(appFile, `const big = 'x'.repeat(400 * 1024);
const server = Bun.serve({ port: 0, fetch: request => {
  const url = new URL(request.url);
  if (url.pathname === '/sign-in') return new Response('', { status: 302, headers: { location: '/', 'set-cookie': 'user=' + url.searchParams.get('user') + '; Path=/' } });
  if (url.pathname === '/big') return new Response(big);
  const user = (request.headers.get('cookie') ?? '').match(/user=([^;]*)/)?.[1] ?? 'guest';
  return new Response('<h1>Signed in as ' + user + '</h1>', { headers: { 'content-type': 'text/html' } });
} });
console.log(server.port);
`);
    const appProcess = Bun.spawn([process.execPath, appFile], { stdout: 'pipe' });
    const { value } = await appProcess.stdout.getReader().read();
    const port = Number(new TextDecoder().decode(value).trim());
    const artifacts = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = dir;
    try {
      writeTestProject([{ name: 'app', url: `http://localhost:${port}` }], false, login, String(real), true);
      const { error, lanes: [sessions] } = signIn(login, 'ann, bob');
      expect(error).toBe('');
      const timed = (slow: boolean) => `import { test, expect } from 'ew-qa';
${slow ? 'test.use({ slowNetwork: true });' : ''}
test('two users', async ({ page, secondPage }) => {
  await page.goto('/');
  await expect(page.getByRole('heading')).toHaveText('Signed in as ann');
  await secondPage.goto('/');
  await expect(secondPage.getByRole('heading')).toHaveText('Signed in as bob');
  // The page itself loads at full speed; its data waits.
  const started = Date.now();
  await page.goto('/big');
  expect(Date.now() - started).toBeLessThan(1500);
  for (const each of [page, secondPage]) {
    const asked = Date.now();
    await each.evaluate(() => fetch('/big').then(response => response.text()));
    expect(Date.now() - asked)${slow ? '.toBeGreaterThan(1500)' : '.toBeLessThan(1500)'};
  }
});
`;
      writeFileSync(join(dir, 'qa', 'tests', 'slow.spec.ts'), timed(true));
      writeFileSync(join(dir, 'qa', 'tests', 'fast.spec.ts'), timed(false));
      const { results } = await runTests(['tests/slow.spec.ts', 'tests/fast.spec.ts'], false, 'results', login, sessions);
      expect(results.map(r => [r.file, r.status, r.error])).toEqual([['tests/fast.spec.ts', 'passed', ''], ['tests/slow.spec.ts', 'passed', '']]);
    } finally {
      process.env.ARTIFACTS_DIR = artifacts;
      appProcess.kill();
    }
  }, 120_000);
  test.skipIf(!real)('Playwright: two users sign in, a file goes in, a test is written and replays', async () => {
    const { problem, project } = await walk(String(real), { users: 'ann, bob' });
    expect(problem).toBe('');
    expect(readFileSync(join(project, 'tests', 'ew-tester-check.spec.ts'), 'utf8')).toContain('secondPage');
  }, 180_000);
  test.skipIf(!real)("Playwright: a modal dialog, or a body of no height, on the app's start page does not stop the check", async () => {
    const modal = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("<style>body{margin:0;height:0}</style><h1>Bills</h1><dialog id=d>Accept cookies</dialog><script>d.showModal()</script>", { headers: { "content-type": "text/html" } }) })'`;
    expect((await walk(String(real), { command: modal, login: '' })).problem).toBe('');
  }, 180_000);
});

describe("the tester's browser tool has a limit per call", () => {
  const guard = join(PACK, '.shared', 'qa-tool-guard.ts');
  test('a call over the limit is an error the tester reads, and the next call gets a server started again', async () => {
    const dir = scratch();
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    // The client offers its own working folder; the guard gives the server the QA project instead.
    const log = join(dir, 'tool-errors.jsonl');
    const client = mcpClient([process.execPath, guard, '1000', dir, log, 'node', join(bin, 'node_modules', 'playwright', 'cli.js'), 'run-test-mcp-server'], scratch());
    await client.open();
    const first = await client.call('browser_click', { target: 'button' });
    expect(first.error).toBe(false);
    const started = Date.now();
    const hung = await client.call('browser_click', { target: 'hang' });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(hung).toMatchObject({ error: true, text: expect.stringContaining('did not answer within 1 s') });
    // Every error answer the tester got is logged, with its tool; an answer that is no error is not.
    const logged = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    expect(logged()).toEqual([{ at: expect.any(Number), tool: 'browser_click', text: hung.text, by: 'guard' }]);
    // Another server, given the tester's handshake: it asks for the workspace and takes files from it.
    const again = await client.call('browser_click', { target: 'button' });
    expect(again.error).toBe(false);
    expect(again.text).not.toBe(first.text);
    writeFileSync(join(dir, 'in.pdf'), 'pdf');
    expect(await client.call('browser_file_upload', { paths: [join(dir, 'in.pdf')] })).toEqual({ error: false, text: 'uploaded' });
    const missing = await client.call('generator_setup_page', { plan: 'p', seedFile: 'tests/none.spec.ts' });
    expect(missing).toEqual({ error: true, text: 'Error: seed file not found: tests/none.spec.ts' });
    expect(logged().at(-1)).toEqual({ at: expect.any(Number), tool: 'generator_setup_page', text: missing.text });
    expect(logged()).toHaveLength(2);
    // A call the tester cancels holds no limit: the server it moved on with is not ended.
    const given = client.call('browser_click', { target: 'hang' });
    client.cancel();
    await Bun.sleep(1500);
    expect((await client.call('browser_click', { target: 'button' })).text).toBe(again.text);
    void given;
    await client.close();
  }, 30_000);

  test('a scenario whose time is over can only be written down; the next one gets its own time', async () => {
    const dir = scratch();
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    mkdirSync(join(dir, 'tests'));
    writeFileSync(join(dir, 'tests', 'seed.spec.ts'), 'seed');
    const log = join(dir, 'tool-errors.jsonl');
    const client = mcpClient([process.execPath, guard, '60000', dir, log, 'sh', '-c', `cd "${dir}" && EW_QA_SCENARIO_MS= exec node "${join(bin, 'node_modules', 'playwright', 'cli.js')}" run-test-mcp-server`], scratch(), { EW_QA_SCENARIO_MS: '1000' });
    await client.open();
    const setup = (plan: string) => client.call('generator_setup_page', { plan, seedFile: 'tests/seed.spec.ts' });
    expect((await setup('AE1: share a file')).error).toBe(false);
    expect((await client.call('browser_click', { target: 'button' })).error).toBe(false);
    await Bun.sleep(1200);
    const late = await client.call('browser_click', { target: 'button' });
    expect(late).toMatchObject({ error: true, text: expect.stringContaining('minutes for scenario AE1 are over') });
    // The guard's own answer, so a block that quotes it is confirmed.
    expect(readFileSync(log, 'utf8')).toContain('"by":"guard"');
    // A new page for the same scenario brings no new time.
    await setup('AE1: share a file, again');
    expect((await client.call('browser_click', { target: 'button' })).error).toBe(true);
    expect((await client.call('generator_write_test', { fileName: 'tests/AE1.spec.ts', code: 'x' })).error).toBe(false);
    expect((await setup('AE2: rename')).error).toBe(false);
    expect((await client.call('browser_click', { target: 'button' })).error).toBe(false);
    await client.close();
  }, 30_000);

  test("the guard's code for a tool is built from its numbers and names only", () => {
    expect(ownCode('browser_navigate_forward')).toBe('async (page) => { await page.goForward(); }');
    expect(ownCode('browser_mouse_click_xy', { x: 5, y: 6, clickCount: 2 })).toBe("async (page) => { await page.mouse.click(5, 6, { ...{ button: 'left' }, clickCount: 2, delay: 0 }); }");
    expect(ownCode('browser_mouse_drag_xy', { startX: 1, startY: 2, endX: 3, endY: 4 })).toBe('async (page) => { await page.mouse.move(1, 2); await page.mouse.down(); await page.mouse.move(3, 4, { steps: 10 }); await page.mouse.up(); }');
    expect(ownCode('browser_mouse_wheel', { deltaY: 300 })).toBe('async (page) => { await page.mouse.wheel(0, 300); }');
    expect(ownCode('browser_keyup', { key: "a'); x('" })).toBe(`async (page) => { await page.keyboard.up(${JSON.stringify("a'); x('")}); }`);
    expect(() => ownCode('browser_mouse_up', { button: 'left); x(' })).toThrow('button is left, right or middle');
    expect(() => ownCode('browser_keydown', {})).toThrow('key is the name of a key');
    expect(() => ownCode('browser_mouse_move_xy', { x: 1 })).toThrow('not a number');
    expect(ownCode('browser_click', { x: 1 })).toBeUndefined();
  });

  test('the tools the server lists but does not run are run by the guard or hidden, and a bare pause is cut', async () => {
    const dir = scratch();
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    const log = join(dir, 'tool-errors.jsonl');
    const client = mcpClient([process.execPath, guard, '60000', dir, log, 'node', join(bin, 'node_modules', 'playwright', 'cli.js'), 'run-test-mcp-server'], scratch());
    await client.open();
    expect(await client.list()).toEqual(['browser_click', 'browser_reload', 'browser_mouse_down', 'browser_wait_for', 'browser_run_code_unsafe']);
    expect(await client.call('browser_reload', { intent: undefined })).toEqual({ error: false, text: 'ran async (page) => { await page.reload(); }' });
    expect(await client.call('browser_mouse_down', { button: 'right' })).toEqual({ error: false, text: "ran async (page) => { await page.mouse.down({ button: 'right' }); }" });
    // Only numbers and names go into the code; anything else is the tool's own error.
    const refused = await client.call('browser_mouse_move_xy', { x: '1); process.exit(', y: 2 });
    expect(refused).toEqual({ error: true, text: 'Error: browser_mouse_move_xy: a coordinate or count is not a number.' });
    expect(readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))).toEqual([{ at: expect.any(Number), tool: 'browser_mouse_move_xy', text: refused.text }]);
    const pause = await client.call('browser_wait_for', { time: 30 });
    expect(pause).toEqual({ error: false, text: expect.stringContaining('The pause was cut from 30 s to 5 s.') });
    expect(pause.text).toContain('waited {"intent":"check","time":5}');
    // A wait for text keeps its time, as the limit of that wait.
    expect(await client.call('browser_wait_for', { text: 'Saved', time: 30 })).toEqual({ error: false, text: 'waited {"intent":"check","text":"Saved","time":30}' });
    await client.close();
  }, 30_000);

  // Playwright's own test MCP server where this machine has it, with the config the tester gets.
  const installed = Bun.which('playwright-mcp');
  const real = installed ? [join(dirname(realpathSync(installed)), 'node_modules', 'playwright')].find(dir => existsSync(join(dir, 'cli.js'))) : undefined;
  test.skipIf(!real)('Playwright: a click on an element under another fails within seconds', async () => {
    const page = '<button id="under" onclick="document.title=\'clicked\'">Save</button><div style="position:fixed;inset:0;background:#fff"></div>';
    const app = Bun.serve({ port: 0, fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }) });
    const dir = scratch();
    const artifacts = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = dir;
    try {
      writeTestProject([{ name: 'app', url: `http://localhost:${app.port}` }], false, '', String(real));
      const client = mcpClient([process.execPath, guard, '300000', join(dir, 'qa'), join(dir, 'errors.jsonl'), 'sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', join(dir, 'qa'), 'node', join(String(real), 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs'], dir);
      await client.open();
      expect((await client.call('generator_setup_page', { plan: 'Save.' })).error).toBe(false);
      const started = Date.now();
      const click = await client.call('browser_click', { element: 'Save', target: '#under' });
      expect(Date.now() - started).toBeLessThan(30_000);
      expect(click).toMatchObject({ error: true, text: expect.stringContaining('intercepts pointer events') });
      expect(readFileSync(join(dir, 'errors.jsonl'), 'utf8')).toContain('intercepts pointer events');
      await client.close();
    } finally {
      process.env.ARTIFACTS_DIR = artifacts;
      app.stop(true);
    }
  }, 120_000);
  test.skipIf(!real)('Playwright: reload, forward, the mouse by coordinates and a held key work', async () => {
    const page = '<body style="margin:0"><div id="pad" style="width:300px;height:300px" onmousedown="document.title=\'down\'" onmouseup="document.title+=\' up\'"></div><script>addEventListener("keydown", e => document.title += " " + e.key)</script></body>';
    const app = Bun.serve({ port: 0, fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }) });
    const dir = scratch();
    const artifacts = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = dir;
    try {
      writeTestProject([{ name: 'app', url: `http://localhost:${app.port}` }], false, '', String(real));
      const client = mcpClient([process.execPath, guard, '300000', join(dir, 'qa'), join(dir, 'errors.jsonl'), 'sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', join(dir, 'qa'), 'node', join(String(real), 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs'], dir);
      await client.open();
      const listed = await client.list();
      expect(listed).toEqual(expect.arrayContaining(['browser_reload', 'browser_navigate_forward', 'browser_mouse_drag_xy', 'browser_keydown']));
      expect(listed).not.toContain('browser_check');
      expect((await client.call('generator_setup_page', { plan: 'Pad.' })).error).toBe(false);
      // The tools' own schemas do not ask for the intent the server's code tool needs.
      for (const [name, args] of [['browser_reload', { intent: undefined }], ['browser_navigate_forward', { intent: undefined }], ['browser_mouse_move_xy', { x: 50, y: 50 }], ['browser_mouse_down', {}], ['browser_mouse_up', {}], ['browser_keydown', { key: 'Shift' }], ['browser_keyup', { key: 'Shift' }]] as const) {
        expect({ name, ...(await client.call(name, args)) }).toMatchObject({ name, error: false });
      }
      expect((await client.call('browser_evaluate', { function: '() => document.title' })).text).toContain('down up Shift');
      await client.close();
    } finally {
      process.env.ARTIFACTS_DIR = artifacts;
      app.stop(true);
    }
  }, 120_000);
  test.skipIf(!real)('Playwright: what a downloaded file holds is told, and the app can open it again', async () => {
    const page = `<a id="csv" download="bill.csv" href="data:text/csv,Name%2CTotal%0ADinner%2C10">CSV</a><a id="pdf" download="bill.pdf" href="data:application/pdf;base64,${Buffer.from('%PDF-1.7\n\xff\0', 'latin1').toString('base64')}">PDF</a><input id="open" type="file" onchange="document.title=this.files[0].name">`;
    const app = Bun.serve({ port: 0, fetch: () => new Response(page, { headers: { 'content-type': 'text/html' } }) });
    const dir = scratch();
    const artifacts = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = dir;
    try {
      writeTestProject([{ name: 'app', url: `http://localhost:${app.port}` }], false, '', String(real));
      const client = mcpClient([process.execPath, guard, '300000', join(dir, 'qa'), join(dir, 'errors.jsonl'), 'sh', '-c', 'cd "$1" && shift && exec "$@"', 'sh', join(dir, 'qa'), 'node', join(String(real), 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs'], dir);
      await client.open();
      await client.call('generator_setup_page', { plan: 'Download.' });
      // A slow download is told with the next answer.
      const told = async (target: string) => `${(await client.call('browser_click', { element: 'Download', target })).text}\n${(await client.call('browser_wait_for', { time: 1 })).text}`;
      expect(await told('#csv')).toContain('The downloaded file .playwright-mcp/bill.csv has 20 bytes:\nName,Total\nDinner,10');
      expect(await told('#pdf')).toContain('The downloaded file .playwright-mcp/bill.pdf has 11 bytes, is not text and begins with "%PDF-1.7".');
      await client.call('browser_click', { element: 'Open', target: '#open' });
      expect(await client.call('browser_file_upload', { paths: ['.playwright-mcp/bill.pdf'] })).toMatchObject({ error: false });
      expect((await client.call('browser_evaluate', { function: '() => document.title' })).text).toContain('bill.pdf');
      await client.close();
    } finally {
      process.env.ARTIFACTS_DIR = artifacts;
      app.stop(true);
    }
  }, 120_000);
});
