// The app blind QA runs against, shared by the QA start and finish steps.
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** The QA node's MCP config, written into the checkout because Archon reads `mcp:` from there. */
export const MCP_FILE = '.ew-qa-mcp.json';

export function stopApp() {
  rmSync(MCP_FILE, { force: true });
  const pidFile = join(process.env.ARTIFACTS_DIR ?? '', 'qa', 'app.pid');
  if (!existsSync(pidFile)) return;
  try {
    process.kill(-Number(readFileSync(pidFile, 'utf8')), 'SIGTERM');
  } catch {
    // already gone
  }
  rmSync(pidFile, { force: true });
}
