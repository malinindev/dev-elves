import { afterEach, describe, expect, test } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { awaitPlanned, linked, PLANNED_MCP } from '../workflows/.shared/mcp.ts';
import { PACK, scratch, writeJson } from './helpers.ts';

const BRIDGE = join(PACK, '.shared', 'mcp-bridge.ts');
const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});

type Message = { id?: number | string; method?: string; params?: { name?: string }; result?: { content?: { text: string }[]; isError?: boolean; tools?: { name: string; description?: string }[]; instructions?: string }; error?: { message: string } };

const freePort = () =>
  new Promise<number>(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/** An MCP server over HTTP that knows only the sessions it opened, and what each request carried. */
function httpServer(port: number, answer: 'json' | 'sse' = 'json') {
  const sessions = new Set<string>();
  const failing: { method: string; how: '' | 'error' | 'hang' } = { method: '', how: '' };
  const seen: { method?: string; token: string | null; version: string | null }[] = [];
  const server = Bun.serve({
    port,
    hostname: '127.0.0.1',
    async fetch(request) {
      const message = (await request.json()) as Message;
      seen.push({ method: message.method, token: request.headers.get('x-token'), version: request.headers.get('mcp-protocol-version') });
      const reply = (result: object, headers: Record<string, string> = {}) => {
        const body = JSON.stringify({ jsonrpc: '2.0', id: message.id, result });
        return answer === 'json' ? Response.json(JSON.parse(body), { headers }) : new Response(`event: message\ndata: ${body}\n\n`, { headers: { ...headers, 'content-type': 'text/event-stream' } });
      };
      if (message.method === 'initialize') {
        const id = crypto.randomUUID();
        sessions.add(id);
        return reply({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, instructions: 'read me', serverInfo: { name: 'docs', version: '1' } }, { 'mcp-session-id': id });
      }
      if (!sessions.has(request.headers.get('mcp-session-id') ?? '')) return new Response('no such session', { status: 404 });
      if (message.id === undefined) return answer === 'json' ? Response.json(null) : new Response(null, { status: 202 });
      if (message.method === failing.method && failing.how === 'error') return new Response('upstream broke', { status: 503 });
      if (message.method === failing.method && failing.how === 'hang') await Bun.sleep(60_000);
      if (message.method === 'tools/list') return reply({ tools: [{ name: 'search' }] });
      return reply({ content: [{ type: 'text', text: `found by ${message.params?.name}` }] });
    },
  });
  const stop = () => void server.stop(true);
  ends.push(stop);
  return { stop, seen, forget: () => sessions.clear(), fails: (method: string, how: typeof failing.how) => Object.assign(failing, { method, how }) };
}

/** The agent's side of the bridge. */
function agent(args: string[], env: Record<string, string>) {
  const child = spawn(process.execPath, [BRIDGE, 'docs', ...args], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, EW_MCP_FIRST_MS: '500', EW_MCP_RECONNECT_MS: '1500', EW_POLL_MS: '200', ...env } });
  ends.push(() => void child.kill('SIGKILL'));
  const waiting = new Map<number, (message: Message) => void>();
  const told: string[] = [];
  let buffer = '';
  let next = 0;
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const message = JSON.parse(line) as Message;
      if (message.method) told.push(message.method);
      else waiting.get(Number(message.id))?.(message);
    }
  });
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const ask = (method: string, params: object = {}) => {
    next += 1;
    const id = next;
    const answer = new Promise<Message>(resolve => waiting.set(id, resolve));
    send({ id, method, params });
    return answer;
  };
  return {
    told,
    child,
    send,
    start: async () => {
      const answer = await ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      send({ method: 'notifications/initialized' });
      return answer;
    },
    tools: async () => ((await ask('tools/list')).result?.tools ?? []).map(tool => tool.name),
    call: async (name: string) => {
      const { result, error } = await ask('tools/call', { name, arguments: {} });
      return { failed: Boolean(result?.isError || error), text: result?.content?.[0]?.text ?? error?.message ?? '' };
    },
  };
}
const until = async (met: () => boolean) => {
  for (let i = 0; i < 100 && !met(); i += 1) await Bun.sleep(50);
  expect(met()).toBe(true);
};

describe('the bridge between an agent and an MCP server', () => {
  for (const answer of ['json', 'sse'] as const) {
    test(`passes everything on, with the server's sign-in and its instructions (${answer})`, async () => {
      const port = await freePort();
      const server = httpServer(port, answer);
      const { start, tools, call } = agent([], { EW_MCP_URL: `http://127.0.0.1:${port}`, EW_MCP_HEADER_0: 'X-Token: a: b' });
      expect((await start()).result?.instructions).toBe('read me');
      expect(await tools()).toEqual(['search']);
      expect(await call('search')).toEqual({ failed: false, text: 'found by search' });
      expect(server.seen.map(each => each.method)).toEqual(['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
      expect(server.seen.every(each => each.token === 'a: b')).toBe(true);
      expect(server.seen.at(-1)?.version).toBe('2025-06-18');
    });
  }

  test('a server that is down as the step starts does not fail it: the agent gets `reconnect`, and the tools once it is back', async () => {
    const port = await freePort();
    const { start, tools, call, told } = agent([], { EW_MCP_URL: `http://127.0.0.1:${port}` });
    expect((await start()).error).toBeUndefined();
    expect(await tools()).toEqual(['reconnect']);
    const without = await call('reconnect');
    expect(without.failed).toBe(true);
    expect(without.text).toContain('The MCP server docs does not answer');
    expect(without.text).toContain('go on without it');
    httpServer(port);
    // On its own, with no call of the agent.
    await until(() => told.includes('notifications/tools/list_changed'));
    expect(await call('reconnect')).toMatchObject({ failed: false });
    expect(await tools()).toEqual(['search']);
  }, 15_000);

  test('a server restarted, or gone for a while, in the middle of a step: the same call goes through', async () => {
    const port = await freePort();
    const first = httpServer(port);
    const { start, tools, call } = agent([], { EW_MCP_URL: `http://127.0.0.1:${port}` });
    await start();
    await tools();
    first.forget();
    expect(await call('search')).toMatchObject({ failed: false });
    first.stop();
    const asked = call('search');
    await Bun.sleep(300);
    const second = httpServer(port);
    expect(await asked).toMatchObject({ failed: false });
    expect(second.seen.filter(each => each.method === 'tools/call')).toHaveLength(1);
  }, 15_000);

  test('a call the server may have carried out is not sent again: the agent is told', async () => {
    const port = await freePort();
    const server = httpServer(port);
    server.fails('tools/call', 'error');
    const { start, call } = agent([], { EW_MCP_URL: `http://127.0.0.1:${port}` });
    await start();
    const answer = await call('search');
    expect(answer.failed).toBe(true);
    expect(answer.text).toContain('HTTP 503 upstream broke');
    expect(answer.text).toContain('may not have been carried out');
    expect(server.seen.filter(each => each.method === 'tools/call')).toHaveLength(1);
  });

  for (const how of ['error', 'hang'] as const) {
    test(`a server that connects and gives no list of tools counts as down (${how})`, async () => {
      const port = await freePort();
      const server = httpServer(port);
      server.fails('tools/list', how);
      const { start, tools, call, told } = agent([], { EW_MCP_URL: `http://127.0.0.1:${port}` });
      await start();
      expect(await tools()).toEqual(['reconnect']);
      server.fails('', '');
      await until(() => told.includes('notifications/tools/list_changed'));
      expect(await tools()).toEqual(['search']);
      expect(await call('search')).toMatchObject({ failed: false });
    }, 15_000);
  }

  test('a call the agent cancels while the server is down never gets to it', async () => {
    const port = await freePort();
    const { start, send, call } = agent([], { EW_MCP_URL: `http://127.0.0.1:${port}` });
    await start();
    send({ id: 900, method: 'tools/call', params: { name: 'write' } });
    send({ method: 'notifications/cancelled', params: { requestId: 900 } });
    const server = httpServer(port);
    expect(await call('search')).toMatchObject({ failed: false });
    await Bun.sleep(300);
    expect(server.seen.filter(each => each.method === 'tools/call')).toHaveLength(1);
  }, 15_000);

  test('a local server that does not stop when asked, behind a launcher, is ended after the step', async () => {
    const file = join(scratch(), 'pid');
    const { start, child } = agent(['sh', '-c', `sh -c 'trap "" TERM; echo $$ > "${file}"; while :; do sleep 1; done' & wait`], {});
    await start();
    const pid = Number(readFileSync(file, 'utf8'));
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    expect(alive()).toBe(true);
    child.stdin.end();
    await until(() => !alive());
  }, 15_000);

  test('a local server that exits is started again, and ends with the step', async () => {
    const dir = scratch();
    const script = join(dir, 'server.sh');
    // It answers the handshake and one call, then exits.
    writeFileSync(script, `#!/bin/sh
echo $$ >> "${dir}/pids"
while read -r line; do
  id=$(printf '%s' "$line" | sed -nE 's/.*"id":("[^"]*"|[0-9]+).*/\\1/p')
  case "$line" in
    *'"initialize"'*) echo '{"jsonrpc":"2.0","id":'"$id"',"result":{"protocolVersion":"2025-06-18","capabilities":{}}}';;
    *'"die"'*) exit 3;;
    *tools/call*) echo '{"jsonrpc":"2.0","id":'"$id"',"result":{"content":[{"type":"text","text":"local '"$KIND"'"}]}}';;
  esac
done
`);
    chmodSync(script, 0o755);
    const { start, call, child } = agent([script], { KIND: 'one' });
    await start();
    expect(await call('search')).toEqual({ failed: false, text: 'local one' });
    expect((await call('die')).text).toContain('ended before it answered: it exited with 3');
    expect(await call('search')).toEqual({ failed: false, text: 'local one' });
    const pids = readFileSync(join(dir, 'pids'), 'utf8').trim().split('\n');
    expect(pids).toHaveLength(2);
    child.stdin.end();
    await until(() => !existsSync(`/proc/${pids[1]}`) || process.platform !== 'linux');
  }, 15_000);
});

describe('the MCP servers a run needs', () => {
  test('before the plan: those whose sites the task links to', () => {
    const servers = ['plugin:figma:figma', 'plugin:Notion:notion', 'plugin:linear:linear', 'context7'];
    expect(linked('Build https://www.figma.com/design/abc?node-id=1, see (https://app.notion.com/p/x). Not context7.', servers)).toEqual(['plugin:figma:figma', 'plugin:Notion:notion']);
    expect(linked('Rename figma.ts', servers)).toEqual([]);
  });

  test('a step waits for those the plan names, in its file or not, and only for them; one given up on is asked once', async () => {
    const dir = scratch();
    const [up, down, refusing] = [await freePort(), await freePort(), await freePort()];
    httpServer(up);
    const asksSignIn = Bun.serve({ port: refusing, hostname: '127.0.0.1', fetch: () => new Response(null, { status: 401 }) });
    ends.push(() => void asksSignIn.stop(true));
    const at = (port: number) => ({ command: 'bun', args: [], env: { EW_MCP_URL: `http://127.0.0.1:${port}`, EW_MCP_HEADER_0: 'X-Token: a' } });
    writeJson(join(dir, '.ew-mcp.json'), { mcpServers: { docs: at(up), slack: at(down), playwright: { command: 'x' } } });
    // figma was down as the run began, so the steps' file does not have it.
    const http = (port: number) => ({ type: 'http', url: `http://127.0.0.1:${port}` });
    writeJson(join(dir, 'claude', '.claude.json'), { mcpServers: { docs: http(up), figma: http(down), slack: http(down), notion: http(refusing), board: { ...http(down), type: 'sse' } } });
    const file = () => (JSON.parse(readFileSync(join(dir, '.ew-mcp.json'), 'utf8')) as { mcpServers: Record<string, { command?: string; url?: string }> }).mcpServers;
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'claude'), `#!/bin/sh\ncat "${dir}/listing"\n`);
    chmodSync(join(dir, 'bin', 'claude'), 0o755);
    mkdirSync(join(dir, 'artifacts', 'plan'), { recursive: true });
    const [cwd, env] = [process.cwd(), { ...process.env }];
    const waited = async (planned: string[] | undefined, givenUp: string[] = []) => {
      if (planned) writeJson(join(dir, 'artifacts', PLANNED_MCP), planned);
      const from = Date.now();
      const { down, refused } = await awaitPlanned(givenUp);
      return { down, refused, long: Date.now() - from > 500 };
    };
    process.chdir(dir);
    Object.assign(process.env, { ARTIFACTS_DIR: join(dir, 'artifacts'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: `${join(dir, 'bin')}:${process.env.PATH}`, EW_MCP_WAIT_MS: '700', EW_POLL_MS: '100' });
    try {
      // A run planned by an earlier version names none.
      expect(await waited(undefined)).toEqual({ down: [], refused: [], long: false });
      expect(await waited(['docs', 'playwright'])).toEqual({ down: [], refused: [], long: false });
      expect(await waited(['docs', 'figma'])).toEqual({ down: ['figma'], refused: [], long: true });
      // Its bridge goes on trying in the steps.
      expect(file().figma?.command).toBe(process.execPath);
      expect((await waited(['docs', 'figma'], ['figma'])).down).toEqual(['figma']);
      // One the bridge cannot serve is not declared while it does not connect: that would fail the step.
      writeFileSync(join(dir, 'listing'), '');
      expect((await waited(['board'], ['board'])).down).toEqual(['board']);
      expect(file().board).toBeUndefined();
      setTimeout(() => httpServer(down), 200);
      expect((await waited(['figma'])).down).toEqual([]);
      // Only Claude Code can sign in to notion: the steps get it directly, and only while that works.
      writeFileSync(join(dir, 'listing'), 'notion: http://x (HTTP) - ✔ Connected\n');
      expect((await waited(['notion'])).down).toEqual([]);
      expect(file().notion?.url).toBe(`http://127.0.0.1:${refusing}`);
      writeFileSync(join(dir, 'listing'), 'notion: http://x (HTTP) - ! Needs authentication\n');
      // Only a person can sign in to it again.
      expect(await waited(['notion'])).toMatchObject({ down: [], refused: ['notion'] });
      expect(file().notion).toBeUndefined();
      expect(await waited(['nowhere'])).toEqual({ down: ['nowhere'], refused: [], long: false });
    } finally {
      process.chdir(cwd);
      process.env = env;
    }
  }, 15_000);
});
