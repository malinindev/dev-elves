// The apps blind QA runs against, shared by the QA start and stop steps.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** The QA node's MCP config, written into the checkout because Archon reads `mcp:` from there. */
export const MCP_FILE = '.ew-qa-mcp.json';

/** One process group ID per line, one per started app. */
export const PIDS_FILE = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa', 'app.pids');

/** Where the browser's config is: a private folder outside the artifacts, since it holds the sign-in secrets. */
export const CONFIG_DIR_FILE = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa', 'browser-config');

export function stopApp() {
  rmSync(MCP_FILE, { force: true });
  // The browser's config holds the sign-in secrets.
  if (existsSync(CONFIG_DIR_FILE())) rmSync(readFileSync(CONFIG_DIR_FILE(), 'utf8').trim(), { recursive: true, force: true });
  rmSync(CONFIG_DIR_FILE(), { force: true });
  if (!existsSync(PIDS_FILE())) return;
  for (const pid of readFileSync(PIDS_FILE(), 'utf8').split('\n').filter(Boolean)) {
    try {
      process.kill(-Number(pid), 'SIGTERM');
    } catch {
      // already gone
    }
  }
  rmSync(PIDS_FILE(), { force: true });
}
