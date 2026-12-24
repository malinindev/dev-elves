// The MCP servers every agent step gets, except blind QA, which keeps its browser alone: the ones
// the person has in Claude Code on this machine. Archon starts a step with none of them, so the run
// writes one file before its first agent: those Claude Code itself reaches now, signed in as the
// person, and a browser. Archon fails a step when a server in the file does not connect, so each is
// behind mcp-bridge.ts, which always does. No server is needed until something says so: a link in
// the task, `required_mcp`, or the plan (plan/mcp.json). A needed one is waited for before a step.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { paced } from './pace.ts';

export const MCP_FILE = '.ew-mcp.json';
/** The servers the plan says the change cannot be finished without, in the run's artifacts. */
export const PLANNED_MCP = 'plan/mcp.json';
const BRIDGE = join(import.meta.dir, 'mcp-bridge.ts');
/** How long a needed server is waited for before the run goes on without it. */
const WAIT_MS = () => paced('EW_MCP_WAIT_MS', 10 * 60_000);
const POLL_MS = () => paced('EW_POLL_MS', 15_000);

type Server = { type?: string; url?: string; headers?: Record<string, string>; command?: string; args?: string[]; env?: Record<string, string> };

const readJson = (file: string): Record<string, unknown> => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
};
const serversIn = (config: Record<string, unknown>) => ((config.mcpServers ?? config) as Record<string, Server>) ?? {};

/** Claude Code's servers: the user's own, and those of installed plugins and plugin folders under skills/. */
function machineServers(): Record<string, Server> {
  const configDir = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  const userFile = process.env.CLAUDE_CONFIG_DIR ? join(configDir, '.claude.json') : join(homedir(), '.claude.json');
  const servers: Record<string, Server> = { ...((readJson(userFile).mcpServers as Record<string, Server>) ?? {}) };

  const installed = (readJson(join(configDir, 'plugins', 'installed_plugins.json')).plugins ?? {}) as Record<string, { installPath: string }[]>;
  const pluginDirs = Object.values(installed).flatMap(entries => entries.map(e => e.installPath));
  const skills = join(configDir, 'skills');
  if (existsSync(skills)) pluginDirs.push(...readdirSync(skills).map(name => join(skills, name)));

  for (const dir of pluginDirs) {
    const manifest = readJson(join(dir, '.claude-plugin', 'plugin.json'));
    const plugin = (manifest.name as string | undefined) ?? dir.split('/').at(-1);
    // A plugin declares servers in .mcp.json, in its manifest, or both.
    const declared = {
      ...serversIn(readJson(join(dir, '.mcp.json'))),
      ...(typeof manifest.mcpServers === 'object' && manifest.mcpServers ? (manifest.mcpServers as Record<string, Server>) : {}),
    };
    // The name Claude Code gives a plugin's server, so it can reuse the sign-in it stored for it.
    const placed = JSON.parse(JSON.stringify(declared).replaceAll('${CLAUDE_PLUGIN_ROOT}', JSON.stringify(dir).slice(1, -1))) as Record<string, Server>;
    for (const [name, server] of Object.entries(placed)) servers[`plugin:${plugin}:${name}`] = server;
  }
  return servers;
}

const expand = (text: string) => text.replace(/\$\{?([A-Z_][A-Z0-9_]*)\}?/g, (whole, name: string) => process.env[name] ?? whole);

/**
 * The servers Claude Code reaches now, by name, from its own health check: it knows the sign-ins.
 * Asked from the home folder, for it starts no local server in a folder the person has not trusted.
 */
export const connected = (listing: string) =>
  new Set(listing.split('\n').filter(line => /[✔✓] Connected\s*$/.test(line)).map(line => line.slice(0, line.indexOf(': '))));
function listing(): { text: string; problem: string } {
  const run = spawnSync('bash', ['-c', 'claude mcp list'], { cwd: homedir(), encoding: 'utf8', timeout: 90_000 });
  const problem = run.error?.message ?? (run.status === 0 ? '' : (run.stderr.trim() || `it ended with ${run.status ?? run.signal}`));
  return { text: run.stdout ?? '', problem };
}

/** Whether a server goes by this name: `figma` is also `plugin:figma:figma`. */
const goesBy = (server: string, name: string) => server === name || server.endsWith(`:${name}`);

/** The servers whose sites the text links to: one named `figma` for www.figma.com. */
export function linked(text: string, servers: string[]): string[] {
  const sites = new Set([...text.matchAll(/https?:\/\/([^\s/:?#)>\]"']+)/gi)].flatMap(([, host = '']) => host.toLowerCase().split('.')));
  return servers.filter(server => sites.has((server.split(':').at(-1) ?? '').toLowerCase()));
}

/** What an HTTP server answers to a handshake now: its status, 0 when it cannot be reached. */
async function status(server: Server): Promise<number> {
  const headers = { ...Object.fromEntries(Object.entries(server.headers ?? {}).map(([key, value]) => [key, expand(value)])), 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'engineering-workflows', version: '1' } } });
  try {
    const response = await fetch(expand(server.url ?? ''), { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
    await response.body?.cancel();
    return response.status;
  } catch {
    return 0;
  }
}

const isBridged = (server: Server | undefined) => Boolean(server?.args?.includes(BRIDGE));
/** The server asks for a sign-in the file does not have. */
const REFUSED = [401, 403];
const direct = (server: Server): Server => ({ ...server, url: expand(server.url ?? '') });

// The checkout's `.env` and `bunfig.toml` are the project's: Bun would load both into the bridge.
const bridge = (...args: string[]) => ({ command: process.execPath, args: ['--no-env-file', '--config=/dev/null', BRIDGE, ...args] });

/**
 * The server behind the bridge. One that only Claude Code can sign in to (OAuth), or that speaks
 * another transport, stays as it is: Claude Code keeps that sign-in for itself.
 */
async function bridged(name: string, server: Server): Promise<Server> {
  const own = Object.keys(server).some(key => !['type', 'url', 'headers', 'command', 'args', 'env'].includes(key));
  if (own || !['http', 'streamable-http', 'stdio', undefined].includes(server.type) || (server.url && !server.type)) return server;
  if (!server.url) return { ...bridge(name, server.command ?? '', ...(server.args ?? [])), ...(server.env && { env: server.env }) };
  // Only an answer tells: a server that is down for a moment is asked again.
  let code = await status(server);
  for (let again = 0; again < 2 && (code === 0 || code >= 500); again += 1) {
    await Bun.sleep(Math.min(POLL_MS(), 2000));
    code = await status(server);
  }
  if (REFUSED.includes(code)) return direct(server);
  // Archon fills in the variables of `env` at each step, so no secret is on disk and a new address is seen.
  const headers = Object.entries(server.headers ?? {}).map(([key, value], i) => [`EW_MCP_HEADER_${i}`, `${key}: ${value}`]);
  return { ...bridge(name), env: { EW_MCP_URL: server.url, ...Object.fromEntries(headers) } };
}

/**
 * Writes the file, keeps it out of git, and returns a warning about what the agents go without, or
 * ''. A server the task links to or `required` names is waited for when it does not answer.
 */
export async function writeStepMcp(task = '', required: string[] = []): Promise<string> {
  const servers = machineServers();
  const names = Object.keys(servers);
  const wanted = linked(task, names);
  const needed = [...wanted, ...names.filter(name => required.some(each => goesBy(name, each)))];
  const until = Date.now() + WAIT_MS();
  let { text, problem } = listing();
  // One that asks for a sign-in answers, and waiting signs nobody in.
  const down = () => needed.filter(name => !connected(text).has(name) && !text.split('\n').some(line => line.startsWith(`${name}: `) && /authenticat/i.test(line)));
  while (down().length && Date.now() < until) {
    await Bun.sleep(POLL_MS());
    ({ text, problem } = listing());
  }
  // The run refuses to start without one of `required` anyway.
  const late = down().filter(name => wanted.includes(name));
  const kept = [...names.filter(name => connected(text).has(name)), ...late];
  const skipped = names.filter(name => !connected(text).has(name));
  const entries = await Promise.all(kept.map(async name => [name, await bridged(name, servers[name] ?? {})] as const));
  // Declared without the bridge, one that does not answer would fail the step.
  const file: Record<string, Server> = Object.fromEntries(entries.filter(([name, server]) => isBridged(server) || !late.includes(name)));
  const browser = Bun.which('playwright-mcp');
  if (browser) file.playwright = await bridged('playwright', { command: browser, args: ['--headless', '--isolated', '--output-dir', join(process.env.ARTIFACTS_DIR ?? '', 'browser')] });
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: file }, null, 2));

  const exclude = join(execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(), 'info', 'exclude');
  if (!existsSync(exclude) || !readFileSync(exclude, 'utf8').split('\n').includes(MCP_FILE)) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `\n${MCP_FILE}\n`);
  }
  if (!skipped.length) return '';
  const tried = late.filter(name => file[name]);
  const why = problem ? `\`claude mcp list\` failed, which says which servers work (${problem.slice(0, 300)})` : 'Claude Code does not reach them now';
  return `The agents go without these MCP servers: ${skipped.join(', ')}. ${why}.${tried.length ? ` The task needs ${tried.join(', ')}: the steps go on trying to reach it.` : ''}`;
}

const written = () => (readJson(MCP_FILE).mcpServers as Record<string, Server> | undefined) ?? {};
/** The servers the steps get, by the name each has in the file. */
export const stepServers = (): string[] => Object.keys(written());

/**
 * Waits for the servers the plan needs before a step; returns those that still do not answer
 * (`down`), and those whose sign-in is gone (`refused`), which only a person can renew. One in
 * `givenUp` was waited for before an earlier step: it is asked once. One that was down when the
 * run began is not in the file yet, and gets there. A local server is not asked: it starts with
 * the step, and its bridge starts it again.
 */
export async function awaitPlanned(givenUp: string[]): Promise<{ down: string[]; refused: string[] }> {
  const planned = readJson(join(process.env.ARTIFACTS_DIR ?? '', PLANNED_MCP)) as unknown as string[];
  if (!Array.isArray(planned) || !planned.length) return { down: [], refused: [] };
  const servers = machineServers();
  const file = written();
  const until = Date.now() + WAIT_MS();
  const refused: string[] = [];
  const wait = async (name: string): Promise<string> => {
    const server = servers[name] ?? {};
    let code = server.url ? await status(server) : 200;
    // 0 is no answer and a 5xx a gateway whose server is down; a refused sign-in is an answer too.
    while ((code === 0 || code >= 500) && !givenUp.includes(name) && Date.now() < until) {
      await Bun.sleep(POLL_MS());
      code = await status(server);
    }
    const now = file[name];
    const entry = REFUSED.includes(code) ? direct(server) : isBridged(now) && now ? now : await bridged(name, server);
    // Declared without the bridge, one that does not connect fails the step: Claude Code says whether it does.
    if (!isBridged(entry) && !connected(listing().text).has(name)) {
      delete file[name];
      if (REFUSED.includes(code)) refused.push(name);
      return REFUSED.includes(code) ? '' : name;
    }
    file[name] = entry;
    return isBridged(entry) && (code === 0 || code >= 500) ? name : '';
  };
  const names = planned.map(each => Object.keys(servers).find(name => goesBy(name, each)));
  const answers = await Promise.all([...new Set(names)].map(name => (name ? wait(name) : '')));
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: file }, null, 2));
  // The browser is the pack's own; any other name the machine does not have cannot be waited for.
  const unknown = planned.filter((each, i) => !names[i] && !Object.keys(file).some(name => goesBy(name, each)));
  return { down: [...answers.filter(Boolean), ...unknown], refused };
}
