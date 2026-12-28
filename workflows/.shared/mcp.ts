// The MCP servers every agent step gets, except blind QA, which keeps its browser alone: the ones
// the person has in Claude Code on this machine. Archon starts a step with none of them, and fails one
// whose server does not connect, so before each step (mcp-servers) a file is written with those Claude
// Code itself reaches now, signed in as the person, and a browser. No server is needed until
// something says so: a link in the task, `required_mcp`, or the plan (plan/mcp.json).
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { paced } from './pace.ts';

export const MCP_FILE = '.ew-mcp.json';
/** In the run's artifacts: the servers the plan says the change cannot be finished without, those the task links to, and those a person let the run go on without. */
export const PLANNED_MCP = 'plan/mcp.json';
const LINKED = 'mcp-linked.json';
const WITHOUT = 'mcp-without.json';

const artifact = (name: string) => join(process.env.ARTIFACTS_DIR ?? '', name);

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

/** Keeps for the steps which servers the task links to. */
export function noteLinked(task: string) {
  writeFileSync(artifact(LINKED), JSON.stringify(linked(task, Object.keys(machineServers()))));
}

/** The servers of required_mcp, each with a request that only reads: `<server>: <request>`, one per line. */
export const requiredMcp = (setting: string) =>
  setting.split('\n').map(line => /^\s*(\S+):\s+(.+?)\s*$/.exec(line)).filter(m => m !== null).map(m => ({ server: m[1] ?? '', request: m[2] ?? '' }));

/** What Claude Code said of its servers: those the steps get, those that ask for a sign-in, and why it could not say. */
type Seen = { given: string[]; signedOut: string[]; problem: string };

/** Writes the file for the next step and keeps it out of git. */
export function writeStepMcp(): Seen {
  const servers = machineServers();
  const { text, problem } = listing();
  const up = connected(text);
  // Archon fills in the variables of `env` and `headers` at each step, but not those of an address.
  const file = Object.fromEntries(Object.entries(servers).filter(([name]) => up.has(name)).map(([name, server]) => [name, server.url ? { ...server, url: expand(server.url) } : server]));
  const browser = Bun.which('playwright-mcp');
  if (browser) file.playwright = { command: browser, args: ['--headless', '--isolated', '--output-dir', artifact('browser')] };
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: file }, null, 2));

  const exclude = join(execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(), 'info', 'exclude');
  if (!existsSync(exclude) || !readFileSync(exclude, 'utf8').split('\n').includes(MCP_FILE)) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `\n${MCP_FILE}\n`);
  }
  const signedOut = text.split('\n').filter(line => /authenticat/i.test(line)).map(line => line.slice(0, line.indexOf(': ')));
  return { given: Object.keys(file), signedOut, problem: problem && `\`claude mcp list\`, which says which servers work, failed: ${problem.slice(0, 300)}` };
}

const list = (file: string) => (existsSync(artifact(file)) ? (JSON.parse(readFileSync(artifact(file), 'utf8')) as string[]) : []);
/** The needed servers the steps do not get, but those a person let the run go on without: `down`, or asking for a sign-in. */
function missing(required: string, { given, signedOut }: Seen) {
  const without = list(WITHOUT);
  const needed = [...new Set([...list(LINKED), ...list(PLANNED_MCP), ...requiredMcp(required).map(each => each.server)])];
  const lost = needed.filter(name => !without.includes(name) && !given.some(server => goesBy(server, name)));
  const asks = (name: string) => signedOut.some(server => goesBy(server, name));
  return { down: lost.filter(name => !asks(name)), refused: lost.filter(asks) };
}

/** Writes the file, waiting for the needed servers that do not answer; returns what to ask a person about those still missing, or ''. */
export async function giveServers(required: string): Promise<string> {
  const until = Date.now() + paced('EW_MCP_WAIT_MS', 10 * 60_000);
  let seen = writeStepMcp();
  let { down, refused } = missing(required, seen);
  // One that asks for a sign-in answers, and waiting signs nobody in.
  while (down.length && !refused.length && Date.now() < until) {
    await Bun.sleep(paced('EW_POLL_MS', 15_000));
    seen = writeStepMcp();
    ({ down, refused } = missing(required, seen));
  }
  return [
    refused.length ? `The work needs these MCP servers, and they ask for a sign-in: ${refused.join(', ')}. Sign in on the machine of this run: \`claude\`, then \`/mcp\`.` : '',
    down.length ? `The work needs these MCP servers, and they do not answer: ${down.join(', ')}. ${seen.problem || '`claude mcp list` on the machine of this run shows their state.'}` : '',
  ].filter(Boolean).join('\n\n');
}

/** A person said to go on without the needed servers that do not answer now. */
export function goOnWithout(required: string) {
  const { down, refused } = missing(required, writeStepMcp());
  writeFileSync(artifact(WITHOUT), JSON.stringify([...list(WITHOUT), ...down, ...refused]));
}
