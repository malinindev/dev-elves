import { afterEach, describe, expect, test } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { type GuardSettings, laneDir, type Settings, testerServer } from '../workflows/.shared/qa-app.ts';
import { testerPathProblem } from '../workflows/.shared/qa-tester-check.ts';
import { fakePlaywright, PACK, scratch, writeJson } from './helpers.ts';

const GUARD = join(PACK, '.shared', 'qa-tool-guard.ts');
/** Playwright's own MCP server, where this machine has it. */
const real = Boolean(Bun.which('playwright-mcp'));

/** An MCP client of the tester's browser tool over stdio, which gives its workspace when asked. */
type Reply = { result?: { content?: { text?: string; mimeType?: string }[]; isError?: boolean; tools?: { name: string }[] } };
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
  const call = async (name: string, args: object = {}) => {
    const reply = await request('tools/call', { name, arguments: args });
    return { error: Boolean(reply.result?.isError), text: (reply.result?.content ?? []).map(part => part.text ?? part.mimeType ?? '').join('\n') };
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

const open: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of open.splice(0)) await close();
});

describe("the tester's browser tool", () => {
  /** The guard in front of the stand-in server, for a session over these checks; `env` is for the guard alone. */
  async function guarded({ checks = [], limit = 60_000, video = true, env = {} }: { checks?: object[]; limit?: number; video?: boolean; env?: Record<string, string> } = {}) {
    const root = scratch();
    const lane = laneDir(1, root);
    const bin = join(root, 'bin');
    fakePlaywright(bin);
    writeJson(join(lane, 'current.json'), { checks, started: 0 });
    const settings: GuardSettings = { limit_ms: limit, root, lane_dir: lane, video };
    const client = mcpClient([process.execPath, GUARD, JSON.stringify(settings), 'sh', '-c', 'cd "$1" && exec "$2"', 'sh', root, join(bin, 'playwright-mcp')], root, env);
    open.push(client.close);
    await client.open();
    const read = (file: string) => (existsSync(join(lane, file)) ? readFileSync(join(lane, file), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);
    return { ...client, root, lane, errors: () => read('tool-errors.jsonl'), calls: (id: string) => read(`raw/${id}.calls.jsonl`) };
  }

  test('a call over the limit is an error the tester reads, and the next call gets a server started again', async () => {
    const { root, call, cancel, errors } = await guarded({ limit: 1000 });
    const first = await call('browser_click', { target: 'button' });
    expect(first.error).toBe(false);
    const started = Date.now();
    const hung = await call('browser_click', { target: 'hang' });
    expect(Date.now() - started).toBeLessThan(5000);
    expect(hung).toMatchObject({ error: true, text: expect.stringContaining('did not answer within 1 s') });
    // Every error answer the tester got is logged, with its tool; an answer that is no error is not.
    expect(errors()).toEqual([{ at: expect.any(Number), tool: 'browser_click', text: hung.text, by: 'guard' }]);
    // Another server, given the tester's handshake.
    const again = await call('browser_click', { target: 'button' });
    expect(again.error).toBe(false);
    expect(again.text).not.toBe(first.text);
    writeFileSync(join(root, 'in.pdf'), 'pdf');
    expect(await call('browser_drop', { target: '#zone', paths: [join(root, 'in.pdf')] })).toEqual({ error: false, text: 'dropped' });
    const denied = await call('browser_file_upload', { paths: ['/etc/passwd'] });
    expect(denied).toMatchObject({ error: true, text: expect.stringContaining('outside allowed roots') });
    // The server's own error is not the guard's.
    expect(errors().at(-1)).toEqual({ at: expect.any(Number), tool: 'browser_file_upload', text: denied.text });
    // A call the tester cancels holds no limit: the server it moved on with is not ended.
    const given = call('browser_click', { target: 'hang' });
    cancel();
    await Bun.sleep(1500);
    expect((await call('browser_click', { target: 'button' })).text).toBe(again.text);
    void given;
  }, 30_000);

  test('a session ends after its time per scenario: then only a video under way can be ended', async () => {
    const { call, errors } = await guarded({ checks: [{ id: 'AE1', device: 'desktop' }, { id: 'AE2', device: 'desktop' }], env: { EW_QA_SCENARIO_MS: '500' } });
    await Bun.sleep(600);
    // Two scenarios, twice the time.
    expect((await call('browser_click', { target: 'button' })).error).toBe(false);
    await Bun.sleep(600);
    const late = await call('browser_click', { target: 'button' });
    expect(late).toMatchObject({ error: true, text: expect.stringContaining('minutes of this session are over') });
    // The guard's own answer, so a block that quotes it is confirmed.
    expect(errors()).toEqual([{ at: expect.any(Number), tool: 'browser_click', text: late.text, by: 'guard' }]);
    expect((await call('browser_stop_video')).error).toBe(false);
  }, 30_000);

  test('what fakes the app or reads its code is neither listed nor run, and two tools of the pack are added', async () => {
    const { root, call, list, errors } = await guarded();
    expect(await list()).toEqual(['browser_navigate', 'browser_click', 'browser_wait_for', 'browser_drop', 'browser_start_video', 'browser_stop_video', 'browser_slow_network', 'view_original']);
    expect(await call('browser_evaluate', { function: '() => 1' })).toEqual({ error: true, text: 'Error: browser_evaluate: you do not have this tool.' });
    // The tester's own mistake: logged as the tool's answer, not the guard's.
    expect(errors()).toEqual([{ at: expect.any(Number), tool: 'browser_evaluate', text: 'Error: browser_evaluate: you do not have this tool.' }]);
    expect((await call('browser_slow_network', { on: true })).text).toMatch(/^ran async \(page\) => .*context\.route/);
    // Only files the tester was given are dropped, and only addresses of the web opened.
    expect(await call('browser_drop', { target: '#zone', data: { 'text/plain': 'x' } })).toMatchObject({ error: true, text: expect.stringContaining('only files you were given') });
    expect(await call('browser_navigate', { url: 'file:///etc/passwd' })).toMatchObject({ error: true, text: expect.stringContaining('only an http address') });
    mkdirSync(join(root, 'originals'));
    writeFileSync(join(root, 'originals', 'menu.png'), 'png');
    expect(await call('view_original', { name: 'menu.png' })).toEqual({ error: false, text: 'image/png' });
    expect(await call('view_original', { name: '../current.json' })).toMatchObject({ error: true, text: expect.stringContaining('is not the name of a picture') });
    const pause = await call('browser_wait_for', { time: 30 });
    expect(pause).toEqual({ error: false, text: 'The pause was cut from 30 s to 5 s. Wait for what you expect instead (text, or textGone with time as its limit): it ends as soon as the page shows it.\nwaited {"time":5}' });
    // A wait for text keeps its time, as the limit of that wait.
    expect(await call('browser_wait_for', { text: 'Saved', time: 30 })).toEqual({ error: false, text: 'waited {"text":"Saved","time":30}' });
    // The second user's browser records nothing.
    expect(await (await guarded({ video: false })).list()).not.toContain('browser_start_video');
  }, 30_000);

  test('a video goes to the file of its main scenario, with the cursor, and what was done in it is written down', async () => {
    const { lane, call, calls } = await guarded({ checks: [{ id: 'AE1', device: 'desktop', main: true }, { id: 'AE2', device: 'desktop', main: false }] });
    await call('browser_click', { target: 'before' });
    expect(await call('browser_start_video', { filename: 'AE2.webm' })).toMatchObject({ error: true, text: expect.stringContaining('one of AE1.webm') });
    expect((await call('browser_start_video', { filename: '../AE1.webm' })).error).toBe(false);
    expect(readFileSync(join(lane, 'raw', 'AE1-desktop.webm'), 'utf8')).toBe(`video ${JSON.stringify({ filename: join(lane, 'raw', 'AE1-desktop.webm'), size: { width: 1280, height: 720 }, cursor: true })}`);
    await call('browser_click', { target: 'button' });
    // Looking at the page is nothing to see.
    await call('browser_snapshot');
    await call('browser_wait_for', { text: 'Saved' });
    await call('browser_stop_video');
    await call('browser_click', { target: 'after' });
    // The start, the click and the wait.
    expect(calls('AE1-desktop')).toHaveLength(3);
    // Recorded again, the file begins anew.
    await call('browser_start_video', { filename: 'AE1' });
    expect(calls('AE1-desktop')).toHaveLength(1);
  }, 30_000);
});

describe.skipIf(!real)("Playwright's own server behind the guard", () => {
  /** The tester's browser as a lane gets it, on a page of this HTML. */
  async function browser(html: string) {
    const app = Bun.serve({ port: 0, fetch: request => (new URL(request.url).pathname === '/data' ? new Response('data') : new Response(html, { headers: { 'content-type': 'text/html' } })) });
    const root = scratch();
    writeJson(join(laneDir(1, root), 'current.json'), { checks: [{ id: 'AE1', device: 'desktop', main: true }], started: 0 });
    const { command, args } = testerServer(GUARD, 1, 'desktop', '', '', false, root);
    const client = mcpClient([command, ...args], root);
    open.push(async () => { await client.close(); await app.stop(true); });
    await client.open();
    expect((await client.call('browser_navigate', { url: app.url.href })).error).toBe(false);
    return { ...client, root };
  }

  test('a click on an element under another fails within seconds', async () => {
    const { call } = await browser('<button id="under">Save</button><div style="position:fixed;inset:0;background:#fff"></div>');
    const started = Date.now();
    const click = await call('browser_click', { element: 'Save', target: '#under' });
    expect(Date.now() - started).toBeLessThan(30_000);
    expect(click).toMatchObject({ error: true, text: expect.stringContaining('intercepts pointer events') });
  }, 60_000);
  test('the mouse by coordinates and a key work, and the slow network slows data alone', async () => {
    const { call, list } = await browser('<body style="margin:0"><div style="width:300px;height:300px" onmousedown="document.title=\'down\'" onmouseup="document.title+=\' up\'"></div><script>addEventListener("keydown", e => document.title += " " + e.key); const load = async () => { const from = Date.now(); await fetch("/data"); document.title = Date.now() - from > 1500 ? "slow" : "fast"; }</script><button onclick="load()">Load</button></body>');
    expect(await list()).toEqual(expect.arrayContaining(['browser_drop', 'browser_mouse_drag_xy', 'browser_press_key', 'browser_start_video', 'browser_slow_network']));
    for (const [name, args] of [['browser_mouse_move_xy', { x: 50, y: 50 }], ['browser_mouse_down', {}], ['browser_mouse_up', {}], ['browser_press_key', { key: 'Shift' }]] as const) {
      expect({ name, ...(await call(name, args)) }).toMatchObject({ name, error: false });
    }
    expect((await call('browser_snapshot')).text).toContain('down up Shift');
    for (const [on, title] of [[true, 'slow'], [false, 'fast']] as const) {
      expect((await call('browser_slow_network', { on })).error).toBe(false);
      await call('browser_click', { element: 'Load', target: 'button' });
      await call('browser_wait_for', { time: 3 });
      expect((await call('browser_snapshot')).text).toContain(`Page Title: ${title}`);
    }
  }, 60_000);
  test('what a downloaded file holds is told, and the app can open it again', async () => {
    const { call, root } = await browser(`<a id="csv" download="bill.csv" href="data:text/csv,Name%2CTotal%0ADinner%2C10">CSV</a><a id="pdf" download="bill.pdf" href="data:application/pdf;base64,${Buffer.from('%PDF-1.7\n\xff\0', 'latin1').toString('base64')}">PDF</a><input id="open" type="file" onchange="document.title=this.files[0].name">`);
    // A slow download is told with the next answer.
    const told = async (target: string) => `${(await call('browser_click', { element: 'Download', target })).text}\n${(await call('browser_wait_for', { time: 1 })).text}`;
    expect(await told('#csv')).toMatch(/The downloaded file \S+bill\.csv has 20 bytes:\nName,Total\nDinner,10/);
    const pdf = await told('#pdf');
    expect(pdf).toContain('has 11 bytes, is not text and begins with "%PDF-1.7".');
    const file = /The downloaded file (\S+bill\.pdf)/.exec(pdf)?.[1] ?? '';
    expect(file).toStartWith(root);
    await call('browser_click', { element: 'Open', target: '#open' });
    expect(await call('browser_file_upload', { paths: [file] })).toMatchObject({ error: false });
    expect((await call('browser_snapshot')).text).toContain('bill.pdf');
  }, 60_000);
});

describe.skipIf(!real || !Bun.which('ffmpeg'))("the tester's path, walked for real", () => {
  /** An app that signs in by a link, `/sign-in?user=<name>`, and shows who is signed in. */
  const app = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: r => { const u = new URL(r.url); if (u.pathname === "/sign-in") return new Response("", { status: 302, headers: { location: "/", "set-cookie": "user=" + u.searchParams.get("user") + "; Path=/" } }); const user = (r.headers.get("cookie") ?? "").match(/user=([^;]*)/)?.[1] ?? "guest"; return new Response("<h1>Signed in as " + user + "</h1>", { headers: { "content-type": "text/html" } }); } })'`;
  test('two users sign in, a file goes in both ways, and a video is recorded and cut', async () => {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    writeFileSync(join(dir, 'bill.csv'), 'item,amount\n');
    const [here, artifacts] = [process.cwd(), process.env.ARTIFACTS_DIR];
    process.chdir(dir);
    process.env.ARTIFACTS_DIR = join(dir, 'artifacts');
    try {
      const login = "await page.goto('/sign-in?user=' + (process.env.EW_QA_USER || 'qa'));\nawait expect(page.getByRole('heading')).not.toHaveText('Signed in as guest');";
      const settings: Settings = { apps: '', command: app, ready_path: '/', seed: '', base: 'HEAD', login, users: 'ann, bob' };
      expect(await testerPathProblem(settings, join(dir, 'bill.csv'), join(dir, 'artifacts', 'tester-check'), GUARD)).toBe('');
    } finally {
      process.chdir(here);
      process.env.ARTIFACTS_DIR = artifacts;
    }
  }, 180_000);
});
