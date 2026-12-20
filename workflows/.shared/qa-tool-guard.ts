// Stands between the QA tester and its browser server (Playwright's test MCP server) and gives
// every tool call a limit: `bun qa-tool-guard.ts <limit-ms> <root> <server command...>`. A call over it
// is answered with an error the tester reads, and the server, which may be stuck in it, is ended
// and started again on the next call, with the tester's own handshake. Archon holds a step's idle
// limit while a tool call is open, so without this one hung call holds the whole run. The guard
// also answers the server's question for the workspace itself, with `root`, the QA project: the
// server writes tests and reads the files the tester adds only inside it, and the tester's client
// would give its own working folder, the checkout, where neither is.
import { type ChildProcess, spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

type Message = { id?: string | number; method?: string; params?: { requestId?: string | number }; result?: unknown; error?: unknown };

const [limit, root, ...command] = process.argv.slice(2);
const LIMIT_MS = Number(limit);
const INIT_ID = 'ew-qa-guard-init';

let server: ChildProcess | undefined;
/** The tester's handshake, replayed to a restarted server. */
let initialize: Message | undefined;
let initialized: Message | undefined;
/** Calls waiting for the server, by their id. */
const open = new Map<string | number, ReturnType<typeof setTimeout>>();
/** Calls already answered by the guard, whose late answer from the server is dropped. */
const answered = new Set<string | number>();
/** What the tester sent while a restarted server was not ready yet. */
let waiting: string[] | undefined;

const parse = (line: string): Message => {
  try {
    return JSON.parse(line) as Message;
  } catch {
    return {};
  }
};
const toTester = (message: Message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const failCall = (id: string | number, text: string) => {
  clearTimeout(open.get(id));
  open.delete(id);
  answered.add(id);
  toTester({ id, result: { content: [{ type: 'text', text }], isError: true } });
};

function lines(stream: NodeJS.ReadableStream, each: (line: string) => void) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
      const line = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      if (line.trim()) each(line);
    }
  });
}

/**
 * Ends the server: SIGTERM, which lets Playwright close its browser, then SIGKILL for a server
 * that cannot answer it. The server stays in the guard's process group (its command execs into
 * node), so whatever ends the guard's group ends it too.
 */
function endServer() {
  const ending = server;
  server = undefined;
  waiting = undefined;
  if (!ending || ending.exitCode !== null || ending.signalCode !== null) return;
  ending.kill('SIGTERM');
  setTimeout(() => ending.kill('SIGKILL'), 3000).unref();
}

function startServer(restart: boolean) {
  const [program, ...args] = command;
  const child = spawn(program, args, { stdio: ['pipe', 'pipe', 'inherit'] });
  server = child;
  const gone = () => {
    if (server !== child) return;
    server = undefined;
    waiting = undefined;
    for (const id of [...open.keys()]) failCall(id, 'Error: the browser tool stopped during this call. The next call starts it again, on a new page.');
  };
  // A server that did not start is one that stopped; a write to one that just ended is its exit.
  child.on('error', gone);
  child.on('exit', gone);
  child.stdin?.on('error', () => undefined);
  lines(child.stdout as NodeJS.ReadableStream, line => {
    if (server !== child) return;
    const message = parse(line);
    if (message.method === 'roots/list' && message.id !== undefined) {
      child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { roots: [{ uri: pathToFileURL(root).href, name: 'qa' }] } })}\n`);
      return;
    }
    if (message.id === INIT_ID && !message.method) {
      // The restarted server took the handshake: what the tester sent meanwhile goes on.
      if (initialized) child.stdin?.write(`${JSON.stringify(initialized)}\n`);
      const queued = waiting ?? [];
      waiting = undefined;
      for (const sent of queued) toServer(sent);
      return;
    }
    if (message.id !== undefined && !message.method) {
      if (answered.delete(message.id)) return;
      clearTimeout(open.get(message.id));
      open.delete(message.id);
    }
    process.stdout.write(`${line}\n`);
  });
  if (restart && initialize) {
    waiting = [];
    child.stdin?.write(`${JSON.stringify({ ...initialize, id: INIT_ID })}\n`);
  }
}

function toServer(line: string, answer = false) {
  if (!server) startServer(true);
  // An answer to the server's own request (the workspace it asks for) is never held back.
  if (waiting && !answer) {
    waiting.push(line);
    return;
  }
  server?.stdin?.write(`${line}\n`);
}

lines(process.stdin, line => {
  const message = parse(line);
  if (message.method === 'initialize') initialize = message;
  if (message.method === 'notifications/initialized') initialized = message;
  // A call the tester gave up on gets no answer from the server, so its limit no longer applies.
  const cancelled = message.method === 'notifications/cancelled' ? message.params?.requestId : undefined;
  if (cancelled !== undefined && open.has(cancelled)) {
    clearTimeout(open.get(cancelled));
    open.delete(cancelled);
    answered.add(cancelled);
  }
  if (message.method === 'tools/call' && message.id !== undefined) {
    const id = message.id;
    open.set(
      id,
      setTimeout(() => {
        // The server is ended, so every call still open on it is answered too.
        for (const call of [...open.keys()]) {
          failCall(call, `Error: the browser tool did not answer within ${LIMIT_MS / 1000} s, so this step failed and the browser was closed. The next call starts it again, on a new page: open the page again before you go on.`);
        }
        endServer();
      }, LIMIT_MS),
    );
  }
  toServer(line, message.id !== undefined && !message.method);
});
process.stdin.on('end', () => {
  const ending = server;
  endServer();
  if (!ending) process.exit(0);
  ending.once('exit', () => process.exit(0));
});
startServer(false);
