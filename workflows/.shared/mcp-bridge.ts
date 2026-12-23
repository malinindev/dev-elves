// Stands between an agent and one MCP server, so that the server's fault is never the step's:
// Archon fails a step, and with it the run, when a server of its `mcp:` file cannot connect as the
// step starts. `bun mcp-bridge.ts <name> [command...]`; without a command the server is the HTTP
// one at EW_MCP_URL, with the headers EW_MCP_HEADER_<n>, each `Name: value`.
// The bridge always answers the agent's handshake and passes everything on. While the server does
// not answer, the agent has one tool of the bridge in place of the server's, `reconnect`; the
// bridge also tries on its own, and tells the agent when the server's tools are back. A server
// that forgot the session or was restarted gets the handshake again, unseen by the agent. A call
// is sent twice only when the server certainly did not take the first.
// Not passed on: what an HTTP server says outside its answers (the GET stream of the protocol).
import { type ChildProcess, spawn } from 'node:child_process';
import { paced } from './pace.ts';

type Id = string | number;
type Message = { id?: Id; method?: string; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } };

const [name = '', ...command] = process.argv.slice(2);
const url = process.env.EW_MCP_URL ?? '';
const headers = Object.entries(process.env).flatMap(([key, line]): [string, string][] => {
  const [, header, value] = (key.startsWith('EW_MCP_HEADER_') && /^([^:]+):\s*(.*)$/.exec(line ?? '')) || [];
  return header ? [[header, value ?? '']] : [];
});

/** How long the agent's handshake waits for the server: Claude Code gives a server 30 seconds. */
const FIRST_MS = paced('EW_MCP_FIRST_MS', 15_000);
/** How long `reconnect`, or a call that finds the server gone, tries to reach it. */
const RECONNECT_MS = paced('EW_MCP_RECONNECT_MS', 60_000);
/** One handshake; a local server may be downloaded by npx first. */
const HANDSHAKE_MS = url ? 15_000 : 120_000;
const AGAIN_MS = paced('EW_POLL_MS', 10_000);
const INIT_ID = 'ew-mcp-bridge-init';
const RECONNECT = 'reconnect';

/** The server did not take the message, so it can be sent again. */
class NotReached extends Error {}

let ready = false;
let why = 'it has not answered yet';
/** The agent's handshake, replayed to the server at each connection, and the server's answer to it. */
let initialize: Message | undefined;
let welcome: Record<string, unknown> = {};
let session = '';
/** The agent was given `reconnect` in place of the server's tools. */
let standingIn = false;
let child: ChildProcess | undefined;
let handshaken: ((message: Message) => void) | undefined;
/** The agent's requests the server has not answered. */
const open = new Set<Id>();
/** The bridge's own requests to the server: their answers are not the agent's. */
const own = new Map<Id, (message: Message) => void>();
/** The agent's requests that wait for the server to be reached; one it cancels meanwhile leaves. */
const held = new Set<Id>();

const toAgent = (message: Message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const say = (id: Id, text: string, isError = false) => toAgent({ id, result: { content: [{ type: 'text', text }], isError } });
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

function fromServer(message: Message) {
  if (message.id === INIT_ID) return handshaken?.(message);
  if (!message.method && message.id !== undefined && own.has(message.id)) return own.get(message.id)?.(message);
  // An answer to nothing the agent waits for: it was given up, and answered, already.
  if (!message.method && message.id !== undefined && !open.delete(message.id)) return;
  toAgent(message);
}

function parsed(text: string): Message[] {
  try {
    const value = JSON.parse(text) as Message | Message[];
    // Some servers answer a notification with `null`.
    return (Array.isArray(value) ? value : [value]).filter(each => each && typeof each === 'object');
  } catch {
    return [];
  }
}

async function eachLine(stream: AsyncIterable<Uint8Array | string>, each: (line: string) => void) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of stream) {
    buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() ?? '';
    lines.forEach(each);
  }
  if (buffer) each(buffer);
}

/** Sends one message over HTTP and takes the answers, to it and to what the server asks meanwhile. */
async function post(message: Message, signal?: AbortSignal) {
  const version = message.id === INIT_ID ? '' : String(welcome.protocolVersion ?? '');
  const sent = [...headers, ['content-type', 'application/json'], ['accept', 'application/json, text/event-stream']] as [string, string][];
  if (session) sent.push(['mcp-session-id', session]);
  if (version) sent.push(['mcp-protocol-version', version]);
  let response: Response;
  try {
    // Without `timeout: false` Bun ends a call after five minutes; the agent has a limit of its own.
    response = await fetch(url, { method: 'POST', headers: sent, body: JSON.stringify({ jsonrpc: '2.0', ...message }), signal, timeout: false } as RequestInit);
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    throw /refused|failedtoopen|notfound/i.test(code) ? new NotReached(reason(error)) : error;
  }
  if (!response.ok) {
    const said = `HTTP ${response.status} ${(await response.text().catch(() => '')).slice(0, 300)}`.trim();
    // 404, and 400 from some, is a session the server no longer knows. A 5xx says nothing: a gateway
    // answers so too when the server broke off in the middle of the call.
    throw response.status === 404 || (response.status === 400 && /session/i.test(said)) ? new NotReached(said) : new Error(said);
  }
  if (message.id === INIT_ID) session = response.headers.get('mcp-session-id') ?? '';
  if (!response.body) return;
  if (!(response.headers.get('content-type') ?? '').includes('text/event-stream')) return parsed(await response.text()).forEach(fromServer);
  let data: string[] = [];
  const flush = () => {
    if (data.length) parsed(data.join('\n')).forEach(fromServer);
    data = [];
  };
  await eachLine(response.body as unknown as AsyncIterable<Uint8Array>, line => {
    if (!line) flush();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  });
  flush();
}

/** Starts the local server; when it ends, what it was asked is answered with an error. */
function startLocal() {
  const [program = '', ...args] = command;
  // A process group of its own: what a launcher such as npx or a shell started ends with it.
  const started = spawn(program, args, { stdio: ['pipe', 'pipe', 'inherit'], detached: true });
  child = started;
  const gone = (text: string) => {
    if (child !== started) return;
    child = undefined;
    // A launcher may leave what it started.
    endGroup(started, 'SIGKILL');
    lost(text);
    const error = { code: -32000, message: `The MCP server ${name} ended before it answered: ${text}` };
    for (const id of open) toAgent({ id, error });
    open.clear();
    for (const [id, answer] of own) answer({ id, error });
  };
  started.on('error', error => gone(error.message));
  started.on('exit', (code, signal) => gone(`it exited with ${code ?? signal}`));
  started.stdin?.on('error', () => {});
  if (started.stdout) void eachLine(started.stdout, line => parsed(line).forEach(fromServer)).catch(() => {});
}

async function toServer(message: Message, signal?: AbortSignal) {
  if (url) return post(message, signal);
  if (!child?.stdin?.writable) throw new NotReached('it is not running');
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
}

function lost(text: string) {
  ready = false;
  why = text;
  handshaken?.({ error: { code: -32000, message: text } });
}

async function handshake() {
  session = '';
  if (!url && !child) startLocal();
  const signal = AbortSignal.timeout(HANDSHAKE_MS);
  const answer = await new Promise<Message>((resolve, reject) => {
    handshaken = resolve;
    signal.addEventListener('abort', () => reject(new Error(`no answer in ${HANDSHAKE_MS / 1000} s`)));
    toServer({ id: INIT_ID, method: 'initialize', params: initialize?.params }, signal).then(() => url && reject(new Error('it ended the connection without an answer')), reject);
  }).finally(() => {
    handshaken = undefined;
  });
  if (answer.error || !answer.result) throw new Error(answer.error?.message ?? 'it answered without a result');
  welcome = answer.result;
  await toServer({ method: 'notifications/initialized' }, signal);
  ready = true;
  if (standingIn) toAgent({ method: 'notifications/tools/list_changed' });
}

function endGroup(server: ChildProcess | undefined, signal: 'SIGTERM' | 'SIGKILL') {
  if (!server?.pid) return;
  try {
    process.kill(-server.pid, signal);
  } catch {
    // It has ended already.
  }
}

let attempt: Promise<void> | undefined;
/** One try to connect, shared by all who want it now. */
function connect(): Promise<void> {
  attempt ??= handshake()
    .catch((error: unknown) => {
      why = reason(error);
      // A local server that hangs in its handshake is started afresh the next time.
      const hung = child;
      child = undefined;
      endGroup(hung, 'SIGKILL');
    })
    .finally(() => {
      attempt = undefined;
    });
  return attempt;
}

/** Tries to reach the server for this long; says whether it answers. */
async function reach(ms: number): Promise<boolean> {
  const until = Date.now() + ms;
  while (!ready) {
    await Promise.race([connect(), Bun.sleep(Math.max(0, until - Date.now()))]);
    if (ready || Date.now() >= until) break;
    await Bun.sleep(Math.min(1000, until - Date.now()));
  }
  return ready;
}

const missing = () => `The MCP server ${name} does not answer (${why}).`;
const WITHOUT = 'Do the work that does not need it. Try again when you come to the work that does; if it still does not answer, go on without it, and name in your result what was left undone or unchecked for that reason.';

/** The server's tools, or `reconnect` when it does not give them soon: the agent's start waits for them. */
async function listTools({ id, params }: Message & { id: Id }) {
  let answer: Message = {};
  if (await reach(0)) {
    const asked = `ew-mcp-bridge-list-${id}`;
    const signal = AbortSignal.timeout(FIRST_MS);
    answer = await new Promise<Message>(resolve => {
      const failed = (error: unknown) => resolve({ error: { code: -32000, message: reason(error) } });
      own.set(asked, resolve);
      signal.addEventListener('abort', () => failed(`it gave no list of tools in ${FIRST_MS / 1000} s`));
      toServer({ id: asked, method: 'tools/list', params }, signal).then(() => url && failed('it ended the connection without a list of tools'), failed);
    });
    own.delete(asked);
    // It has no tools at all; the bridge said it may have, before it knew the server.
    if (answer.error?.code === -32601) answer = { result: { tools: [] } };
  }
  if (answer.result) {
    standingIn = false;
    toAgent({ id, result: answer.result });
    return;
  }
  if (answer.error) {
    lost(answer.error.message);
    // A local server is started afresh, as after a handshake it hangs in.
    endGroup(child, 'SIGKILL');
  }
  standingIn = true;
  const description = `${missing()} Its tools are not available until it does. This tool tries to reach it again, for up to a minute. ${WITHOUT}`;
  toAgent({ id, result: { tools: [{ name: RECONNECT, description, inputSchema: { type: 'object', properties: {} } }] } });
}

async function request(message: Message & { id: Id }) {
  const { id, method } = message;
  if (method === 'tools/call' && message.params?.name === RECONNECT && standingIn) {
    if (await reach(RECONNECT_MS)) say(id, `The MCP server ${name} answers again. Its own tools come in place of this one as soon as it lists them. If they do not come, go on without it.`);
    else say(id, `${missing()} ${WITHOUT}`, true);
    return;
  }
  if (method === 'tools/list') return listTools(message);
  for (let again = false; ; again = true) {
    held.add(id);
    const reached = await reach(RECONNECT_MS);
    // The agent gave this request up while it waited.
    if (!held.delete(id)) return;
    if (!reached) break;
    open.add(id);
    try {
      await toServer(message);
      // Over HTTP the answer comes with the call; a stream that ended without it brings none later.
      if (url && open.delete(id)) toAgent({ id, error: { code: -32000, message: `The MCP server ${name} ended the connection before it answered` } });
      return;
    } catch (error) {
      if (!open.delete(id)) return;
      why = reason(error);
      const notReached = error instanceof NotReached;
      if (notReached) ready = false;
      if (again || !(notReached || method !== 'tools/call')) break;
    }
  }
  if (method === 'tools/call') say(id, `${missing()} The call may not have been carried out. ${WITHOUT}`, true);
  else toAgent({ id, error: { code: -32000, message: missing() } });
}

async function fromAgent(message: Message) {
  const { id, method } = message;
  if (method === 'notifications/cancelled') {
    const given = message.params?.requestId as Id;
    // One the server does not have yet is never sent; one it has is not sent again.
    if (held.delete(given)) return;
    open.delete(given);
  }
  if (method === 'initialize' && id !== undefined) {
    initialize = message;
    await reach(FIRST_MS);
    const own = { protocolVersion: message.params?.protocolVersion, serverInfo: { name, version: '1' } };
    const capabilities = (welcome.capabilities ?? {}) as Record<string, object>;
    toAgent({ id, result: { ...own, ...welcome, capabilities: { ...capabilities, tools: { ...capabilities.tools, listChanged: true } } } });
    setInterval(() => ready || connect(), AGAIN_MS);
  } else if (method === 'ping' && id !== undefined) toAgent({ id, result: {} });
  // The bridge says this itself, at every connection.
  else if (method === 'notifications/initialized') return;
  else if (method && id !== undefined) {
    if (initialize) await request({ ...message, id });
    else toAgent({ id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
  // A notification, or an answer to what the server asked.
  else if (ready) await toServer(message).catch(error => process.stderr.write(`mcp-bridge: ${name}: ${reason(error)}\n`));
}

function end() {
  if (child?.pid) {
    endGroup(child, 'SIGTERM');
    // The agent gives the bridge no time to wait: another process ends a server that does not stop.
    spawn('sh', ['-c', `sleep 3; kill -s KILL -- -${child.pid}`], { detached: true, stdio: 'ignore' }).unref();
  }
  process.exit(0);
}
process.on('SIGTERM', end);
process.on('SIGINT', end);
await eachLine(process.stdin, line => parsed(line).forEach(message => void fromAgent(message)));
end();
