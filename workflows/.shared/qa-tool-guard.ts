// Stands between a QA tester and its browser, Playwright's MCP server: `bun qa-tool-guard.ts
// <settings as JSON> <server command...>` (GuardSettings in qa-app.ts). It does five things.
// - Every call gets a limit. One over it is answered with an error the tester reads, and the
//   server, which may be stuck in it, is ended and started again on the next call: Archon holds a
//   step's idle limit while a call is open, so without this one hung call holds the whole run.
// - The tools that would fake the app's state or read its code are neither listed nor run, and two
//   of the pack's own are added (qa-guard-tools.ts).
// - A session ends after 15 minutes per check: then only a video still running can be stopped.
// - A video goes to the file of its scenario, with the cursor shown, and each action during it is
//   written down with its time, so the pauses can be cut out (qa-video.ts).
// - Every error answer goes to the lane's log, so the pack can tell a scenario blocked by its tool
//   from one the tester left.
// It also shows what a downloaded file holds, and cuts a bare pause to MAX_PAUSE_S.
import { type ChildProcess, spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { paced } from './pace.ts';
import { DEVICES, type GuardSettings } from './qa-app.ts';
import { downloads, isGiven, isSeen, MAX_PAUSE_S, OWN_TOOLS, picture, refusal, SLOW_NETWORK, slowNetworkCode, VIEW_ORIGINAL } from './qa-guard-tools.ts';
import { callsFile, rawVideo } from './qa-video.ts';

type Message = {
  id?: string | number;
  method?: string;
  params?: { requestId?: string | number; name?: string; arguments?: Record<string, unknown> };
  result?: { isError?: boolean; content?: { type?: string; text?: string }[]; tools?: { name: string }[] };
  error?: { message?: string };
};

const [given = '', ...command] = process.argv.slice(2);
const { limit_ms: LIMIT_MS, root, lane_dir: lane, video: mayRecord } = JSON.parse(given) as GuardSettings;
const log = join(lane, 'tool-errors.jsonl');
const current = join(lane, 'current.json');
/** The checks of this session. */
const checks = existsSync(current) ? (JSON.parse(readFileSync(current, 'utf8')) as { checks: { id: string; device: string; main?: boolean }[] }).checks : [];
const SESSION_MS = paced('EW_QA_SCENARIO_MS', 15 * 60_000) * Math.max(1, checks.length);
const began = Date.now();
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
/** When each call went to the server, by its id. */
const sentAt = new Map<string | number, number>();
/** The recording under way, and the calls that start and end one. */
let recording = '';
const recorders = new Map<string | number, string>();
/** What the tester sent while a restarted server was not ready yet. */
let waiting: string[] | undefined;
/** The tester's requests for the tool list, whose answers lose the tools it does not get. */
const listings = new Set<string | number>();
/** Bare pauses the guard cut, by call id, with the seconds asked for: their answers say so. */
const cut = new Map<string | number, number>();

/** Writes down when an action ran, for the video it is seen in; the first line of the file is the start itself. */
const noteAction = (id: string | number, failed: boolean) => {
  const from = sentAt.get(id);
  sentAt.delete(id);
  const starts = recorders.get(id);
  recorders.delete(id);
  if (starts && !failed) recording = starts;
  if (!recording || from === undefined || (!starts && !isSeen(tools.get(id) ?? ''))) return;
  appendFileSync(callsFile(recording), `${JSON.stringify({ from, to: Date.now() })}\n`);
};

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
  if (!tool || !(message.error || message.result?.isError)) return;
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
  sentAt.delete(id);
  recorders.delete(id);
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
    recording = '';
    for (const id of [...open.keys()]) failCall(id, 'Error: the browser tool stopped during this call. The next call starts it again, on a new page.');
  };
  // A server that did not start is one that stopped; a write to one that just ended is its exit.
  child.on('error', gone);
  child.on('exit', gone);
  child.stdin?.on('error', () => undefined);
  lines(child.stdout as NodeJS.ReadableStream, line => {
    if (server !== child) return;
    const message = parse(line);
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
      noteAction(message.id, Boolean(message.error || message.result?.isError));
      if (tools.get(message.id) === 'browser_stop_video') recording = '';
      noteAnswer(message.id, message);
      const asked = cut.get(message.id);
      cut.delete(message.id);
      if (listings.delete(message.id) && message.result?.tools) {
        toTester({ ...message, result: { ...message.result, tools: [...message.result.tools.filter(tool => isGiven(tool.name, mayRecord)), ...OWN_TOOLS] } });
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

function toServer(line: string) {
  if (!server) startServer(true);
  if (waiting) waiting.push(line);
  else server?.stdin?.write(`${line}\n`);
}

/** Answers a call of the tester's without the server. */
const answerCall = (id: string | number, content: object[], isError = false) => {
  const message = { id, result: { content, ...(isError && { isError }) } } as Message;
  noteAnswer(id, message);
  toTester(message);
};
/** The file of a recording the tester asks for: only a main scenario of this session gets one. */
function recordingOf(filename: unknown): string {
  const asked = basename(String(filename ?? '')).replace(/\.\w+$/, '');
  const main = checks.filter(check => check.main);
  const check = main.find(each => each.id === asked);
  if (!check) throw new Error(main.length ? `give \`filename\` as the scenario it shows, one of ${main.map(each => `${each.id}.webm`).join(', ')}` : 'no scenario of yours gets a video');
  return rawVideo(check, lane);
}

/** What a call of the tester's becomes for the server, or null when it is answered here. */
function translated(id: string | number, name: string, args: Record<string, unknown>): { name: string; arguments: Record<string, unknown> } | null {
  if (!isGiven(name, mayRecord)) throw new Error('you do not have this tool');
  const wrong = refusal(name, args);
  if (wrong) throw new Error(wrong);
  if (name === VIEW_ORIGINAL) {
    answerCall(id, [picture(String(args.name ?? ''), join(root, 'originals'))]);
    return null;
  }
  if (name === SLOW_NETWORK) return { name: 'browser_run_code_unsafe', arguments: { code: slowNetworkCode(args.on === true) } };
  if (name === 'browser_start_video') {
    const file = recordingOf(args.filename);
    mkdirSync(dirname(file), { recursive: true });
    for (const old of [file, callsFile(file)]) rmSync(old, { force: true });
    recorders.set(id, file);
    return { name, arguments: { filename: file, size: DEVICES[checks[0]?.device ?? '']?.video ?? DEVICES.desktop?.video, cursor: true } };
  }
  if (name === 'browser_wait_for' && !args.text && !args.textGone && Number(args.time) > MAX_PAUSE_S) {
    cut.set(id, Number(args.time));
    return { name, arguments: { ...args, time: MAX_PAUSE_S } };
  }
  return { name, arguments: args };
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
    if (Date.now() - began > SESSION_MS && name !== 'browser_stop_video') {
      failCall(id, `Error: the ${Math.round(SESSION_MS / 60_000)} minutes of this session are over. Return your results now: what you saw of each scenario, and for one you did not get to, blocked by the tool with this line as evidence.`);
      return;
    }
    let call: ReturnType<typeof translated>;
    try {
      call = translated(id, name, message.params?.arguments ?? {});
    } catch (error) {
      // The tester's own mistake: logged as the tool's answer, not the guard's.
      answerCall(id, [{ type: 'text', text: `Error: ${name}: ${error instanceof Error ? error.message : String(error)}.` }], true);
      return;
    }
    if (!call) return;
    line = JSON.stringify({ ...message, jsonrpc: '2.0', params: { ...message.params, ...call } });
    sentAt.set(id, Date.now());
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
  toServer(line);
});
process.stdin.on('end', () => {
  const ending = server;
  endServer();
  if (!ending) process.exit(0);
  ending.once('exit', () => process.exit(0));
});
startServer(false);
