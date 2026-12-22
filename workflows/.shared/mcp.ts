// The MCP servers every agent step gets, except blind QA, which keeps its browser alone: the ones
// the person has in Claude Code on this machine. Archon starts a step with none of them, and a
// declared server that fails to connect fails the step, so the run writes one file before its
// first agent: those Claude Code itself reaches now, signed in as the person, and a browser.
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const MCP_FILE = '.ew-mcp.json';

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

/** Writes the file, keeps it out of git, and returns a warning about what the agents go without, or ''. */
export function writeStepMcp(): string {
  const { text, problem } = listing();
  const reached = connected(text);
  const kept: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const [name, server] of Object.entries(machineServers())) {
    // Archon expands variables in headers itself, at run time, but not in the URL.
    if (reached.has(name)) kept[name] = server.url ? { ...server, url: expand(server.url) } : server;
    else skipped.push(name);
  }
  const browser = Bun.which('playwright-mcp');
  if (browser) kept.playwright = { command: browser, args: ['--headless', '--isolated', '--output-dir', join(process.env.ARTIFACTS_DIR ?? '', 'browser')] };
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: kept }, null, 2));

  const exclude = join(execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(), 'info', 'exclude');
  if (!existsSync(exclude) || !readFileSync(exclude, 'utf8').split('\n').includes(MCP_FILE)) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `\n${MCP_FILE}\n`);
  }
  if (!skipped.length) return '';
  const why = problem ? `\`claude mcp list\` failed, which says which servers work (${problem.slice(0, 300)})` : 'Claude Code does not reach them now';
  return `The agents go without these MCP servers: ${skipped.join(', ')}. ${why}.`;
}

/** The servers the steps get, by the name each has in the file. */
export const stepServers = (): string[] => Object.keys((readJson(MCP_FILE).mcpServers as Record<string, Server> | undefined) ?? {});
