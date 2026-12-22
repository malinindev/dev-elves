// Stands between the QA tester and its browser server (Playwright's test MCP server) and gives
// every tool call a limit: `bun qa-tool-guard.ts <limit-ms> <root> <log> <server command...>`. A call over it
// is answered with an error the tester reads, and the server, which may be stuck in it, is ended
// and started again on the next call, with the tester's own handshake. Archon holds a step's idle
// limit while a tool call is open, so without this one hung call holds the whole run. The guard
// also answers the server's question for the workspace itself, with `root`, the QA project: the
// server writes tests and reads the files the tester adds only inside it, and the tester's client
// would give its own working folder, the checkout, where neither is. Every error answer the tester
// gets is appended to `log`, a JSON line each, so the pack can tell a scenario blocked by its tool
// from one the tester left. The test server lists every browser tool but runs only some: the guard
// runs reload, forward, the mouse and held keys itself, as fixed Playwright code, and hides the
// rest. An answer that says a file was downloaded also gets what the file holds. It also cuts a
// bare pause to MAX_PAUSE_S: waiting for the text expected ends sooner. A scenario gets SCENARIO_MS from its first page: after that only writing it down is let through.
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { paced } from './pace.ts';
import { downloads, MAX_PAUSE_S, ownCode, UNRUN } from './qa-guard-tools.ts';

type Message = {
  id?: string | number;
  method?: string;
  params?: { requestId?: string | number; name?: string; arguments?: Record<string, unknown> };
  result?: { isError?: boolean; content?: { type?: string; text?: string }[]; tools?: { name: string }[] };
  error?: { message?: string };
};

const [limit, root, log, ...command] = process.argv.slice(2);
const LIMIT_MS = Number(limit);
const SCENARIO_MS = paced('EW_QA_SCENARIO_MS', 15 * 60_000);
/** What still works for a scenario whose time is over: reading its recording, writing and running its test. */
const WRITING = new Set(['generator_read_log', 'generator_write_test', 'test_run']);
const INIT_ID = 'ew-qa-guard-init';

let server: ChildProcess | undefined;
/** The tester's handshake, replayed to a restarted server. */
let initialize: Message | undefined;
let initialized: Message | undefined;
/** Calls waiting for the server, by their id. */
const open = new Map<string | number, ReturnType<typeof setTimeout>>();
/** The tool of each call the tester made, by its id, for the log of error answers. */
const tools = new Map<string | number, string>();
/** Calls already answered by the guard, whose late answer from the server is dropped. */
const answered = new Set<string | number>();
/** The scenario under way, by the ID its plan starts with, and when it got its first page. */
let scenario = { id: '', since: Date.now() };
/** What the tester sent while a restarted server was not ready yet. */
let waiting: string[] | undefined;
/** The tester's requests for the tool list, whose answers lose the tools no one runs. */
const listings = new Set<string | number>();
/** Bare pauses the guard cut, by call id, with the seconds asked for: their answers say so. */
const cut = new Map<string | number, number>();

const parse = (line: string): Message => {
  try {
    return JSON.parse(line) as Message;
  } catch {
    return {};
  }
};
const toTester = (message: Message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
/** Notes an answer to a tool call: an error one goes to the log, marked when the guard gave it. */
const noteAnswer = (id: string | number, message: Message, byGuard = false) => {
  const tool = tools.get(id);
  tools.delete(id);
  if (!tool || !log || !(message.error || message.result?.isError)) return;
  const text = message.error?.message ?? (message.result?.content ?? []).map(part => part.text ?? '').join('\n');
  try {
    appendFileSync(log, `${JSON.stringify({ at: Date.now(), tool, text, ...(byGuard ? { by: 'guard' } : {}) })}\n`);
  } catch (error) {
    // The tester still gets its answer; only the pack's check of a blocked scenario loses it.
    process.stderr.write(`qa-tool-guard: could not log an error answer: ${error instanceof Error ? error.message : String(error)}\n`);
  }
};
const failCall = (id: string | number, text: string) => {
  const sent = open.has(id);
  clearTimeout(open.get(id));
  open.delete(id);
  // A call that never reached the server gets no late answer from it.
  if (sent) answered.add(id);
  const message = { id, result: { content: [{ type: 'text', text }], isError: true } };
  noteAnswer(id, message, true);
  toTester(message);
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
      noteAnswer(message.id, message);
      const asked = cut.get(message.id);
      cut.delete(message.id);
      if (listings.delete(message.id) && message.result?.tools) {
        toTester({ ...message, result: { ...message.result, tools: message.result.tools.filter(tool => !UNRUN.has(tool.name)) } });
        return;
      }
      const content = message.result?.content ?? [];
      const saved = downloads(content.map(part => part.text ?? '').join('\n'), root);
      if (content.length && (saved || asked !== undefined)) {
        const pause = `The pause was cut from ${asked} s to ${MAX_PAUSE_S} s. Wait for what you expect instead (text, or textGone with time as its limit): it ends as soon as the page shows it.`;
        toTester({ ...message, result: { ...message.result, content: [...(asked === undefined ? [] : [{ type: 'text', text: pause }]), ...content, ...(saved ? [{ type: 'text', text: saved }] : [])] } });
        return;
      }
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

lines(process.stdin, received => {
  let line = received;
  const message = parse(line);
  if (message.method === 'initialize') initialize = message;
  if (message.method === 'notifications/initialized') initialized = message;
  // A call the tester gave up on gets no answer from the server, so its limit no longer applies.
  const cancelled = message.method === 'notifications/cancelled' ? message.params?.requestId : undefined;
  if (cancelled !== undefined && open.has(cancelled)) {
    clearTimeout(open.get(cancelled));
    open.delete(cancelled);
    tools.delete(cancelled);
    answered.add(cancelled);
  }
  if (message.method === 'tools/list' && message.id !== undefined) listings.add(message.id);
  if (message.method === 'tools/call' && message.id !== undefined) {
    const id = message.id;
    const name = message.params?.name ?? '';
    tools.set(id, name);
    const args = message.params?.arguments ?? {};
    if (name === 'generator_setup_page') {
      const own = /[\w.-]+/.exec(String(args.plan ?? ''))?.[0] ?? '';
      if (own !== scenario.id) scenario = { id: own, since: Date.now() };
    }
    if (scenario.id && !WRITING.has(name) && Date.now() - scenario.since > SCENARIO_MS) {
      failCall(id, `Error: the ${Math.round(SCENARIO_MS / 60_000)} minutes for scenario ${scenario.id} are over. Write its test from what you recorded, or report it blocked by the tool with this line as evidence, and go on with your next check.`);
      return;
    }
    let code: string | undefined;
    try {
      code = ownCode(name, args);
    } catch (error) {
      // The tester's own mistake, not the guard's: logged as the tool's answer.
      const refused = { id, result: { content: [{ type: 'text', text: `Error: ${name}: ${error instanceof Error ? error.message : String(error)}.` }], isError: true } };
      noteAnswer(id, refused);
      toTester(refused);
      return;
    }
    if (code) line = JSON.stringify({ ...message, jsonrpc: '2.0', params: { ...message.params, name: 'browser_run_code_unsafe', arguments: { intent: typeof args.intent === 'string' && args.intent ? args.intent : name, code } } });
    else if (name === 'browser_wait_for' && !args.text && !args.textGone && Number(args.time) > MAX_PAUSE_S) {
      cut.set(id, Number(args.time));
      line = JSON.stringify({ ...message, jsonrpc: '2.0', params: { ...message.params, arguments: { ...args, time: MAX_PAUSE_S } } });
    }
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
