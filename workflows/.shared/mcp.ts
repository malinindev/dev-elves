// The MCP servers every agent step gets, except blind QA, which keeps its browser alone. Archon
// starts a step with no MCP servers of the machine, and a declared server that fails to connect
// fails the step, so each stage's start script writes one file: the machine's HTTP servers from
// Claude Code's config that answer right now, and a browser.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const MCP_FILE = '.ew-mcp.json';

type Server = { type?: string; url?: string; headers?: Record<string, string> };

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
    for (const [name, server] of Object.entries(declared)) servers[`plugin:${plugin}:${name}`] = server;
  }
  return servers;
}

const expand = (text: string) => text.replace(/\$\{?([A-Z_][A-Z0-9_]*)\}?/g, (whole, name: string) => process.env[name] ?? whole);

/** Whether the server answers an MCP handshake now; Archon would fail the step if it did not. */
async function answers(server: Server): Promise<boolean> {
  try {
    const response = await fetch(server.url ?? '', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...Object.fromEntries(Object.entries(server.headers ?? {}).map(([k, v]) => [k, expand(v)])),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'engineering-workflows', version: '1' } } }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Writes the file, keeps it out of git, and returns the servers it left out, with the reason. */
export async function writeStepMcp(): Promise<string[]> {
  const kept: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const [name, server] of Object.entries(machineServers())) {
    const type = server.type ?? 'stdio';
    if (type !== 'http' && type !== 'sse') {
      skipped.push(`${name} (${type})`);
      continue;
    }
    // Archon expands variables in headers itself, at run time, but not in the URL.
    const url = expand(server.url ?? '');
    if (!url.startsWith('http') || !(await answers({ ...server, url }))) {
      skipped.push(`${name} (does not answer)`);
      continue;
    }
    kept[name] = { ...server, url };
  }
  const browser = Bun.which('playwright-mcp');
  if (browser) kept.playwright = { command: browser, args: ['--headless', '--isolated', '--output-dir', join(process.env.ARTIFACTS_DIR ?? '', 'browser')] };
  writeFileSync(MCP_FILE, JSON.stringify({ mcpServers: kept }, null, 2));

  const exclude = join(execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(), 'info', 'exclude');
  if (!existsSync(exclude) || !readFileSync(exclude, 'utf8').split('\n').includes(MCP_FILE)) {
    mkdirSync(dirname(exclude), { recursive: true });
    appendFileSync(exclude, `\n${MCP_FILE}\n`);
  }
  return skipped;
}
