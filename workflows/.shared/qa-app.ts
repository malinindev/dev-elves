// The apps blind QA runs against, shared by the QA start and stop steps.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** The QA node's MCP config, written into the checkout because Archon reads `mcp:` from there. */
export const MCP_FILE = '.ew-qa-mcp.json';

/** One process group ID per line, one per started app. */
export const PIDS_FILE = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa', 'app.pids');

export function stopApp() {
  rmSync(MCP_FILE, { force: true });
  // The browser's config holds the sign-in secrets.
  rmSync(join(process.env.ARTIFACTS_DIR ?? '', 'qa', 'playwright.json'), { force: true });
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
