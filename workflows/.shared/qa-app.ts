// The apps blind QA runs against, shared by the QA start and stop steps.
import { existsSync, lstatSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/** The QA node's MCP config, written into the checkout because Archon reads `mcp:` from there. */
export const MCP_FILE = '.ew-qa-mcp.json';

/**
 * What QA runs on rather than reports: the apps' logs and process groups, the seed's log, where the
 * browser's config is. Outside the QA folder, so the browser can upload none of it, and a continued
 * run does not take it over.
 */
export const RUNTIME_DIR = () => join(process.env.ARTIFACTS_DIR ?? '', 'qa-runtime');

/** One process group ID per line, one per started app. */
export const PIDS_FILE = () => join(RUNTIME_DIR(), 'app.pids');

/** Where the browser's config is: a private folder outside the artifacts, since it holds the sign-in secrets. */
export const CONFIG_DIR_FILE = () => join(RUNTIME_DIR(), 'browser-config');

/**
 * Removes the browser's config: `playwright.json` in an `ew-qa-` folder of the system's temporary
 * folder that this user owns, and that folder once empty; nothing else, nor through a link.
 */
export const CONFIG_DIR_PREFIX = 'ew-qa-';
export function removeBrowserConfig(dir: string) {
  if (dirname(dir) !== tmpdir() || !basename(dir).startsWith(CONFIG_DIR_PREFIX)) return;
  const folder = (() => { try { return lstatSync(dir); } catch { return undefined; } })();
  if (!folder?.isDirectory() || folder.uid !== process.getuid?.()) return;
  rmSync(join(dir, 'playwright.json'), { force: true });
  try {
    rmdirSync(dir);
  } catch {
    // already gone
  }
}

export function stopApp() {
  rmSync(MCP_FILE, { force: true });
  // The browser's config holds the sign-in secrets.
  if (existsSync(CONFIG_DIR_FILE())) removeBrowserConfig(readFileSync(CONFIG_DIR_FILE(), 'utf8').trim());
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
