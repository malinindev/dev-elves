// The MCP servers the writing steps of Discovery and Specification research with: a browser for
// prototypes and pages that need JavaScript, plus the project's analytics servers when it has
// any. Archon gives a node one MCP file, so both go into one file in the checkout.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const RESEARCH_MCP_FILE = '.ew-research-mcp.json';
const ANALYTICS_FILE = join('.archon', 'mcp', 'analytics.json');

export function writeResearchMcp() {
  const analytics = existsSync(ANALYTICS_FILE) ? (JSON.parse(readFileSync(ANALYTICS_FILE, 'utf8')) as Record<string, unknown>) : {};
  const servers: Record<string, unknown> = { ...((analytics.mcpServers as Record<string, unknown> | undefined) ?? analytics) };
  const browser = Bun.which('playwright-mcp');
  if (browser) {
    const output = join(process.env.ARTIFACTS_DIR ?? '', 'research');
    servers.playwright = { command: browser, args: ['--headless', '--isolated', '--output-dir', output] };
  }
  writeFileSync(RESEARCH_MCP_FILE, JSON.stringify({ mcpServers: servers }, null, 2));
}
