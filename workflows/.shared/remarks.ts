// Open remarks: what the run could not settle and went on without, instead of stopping for a
// person. Each belongs to one pull request of a stack (its slice name) or to the whole change. They
// go into the "Open remarks" section of the pull requests' descriptions once delivery is over
// (engineer-deliver/settle), and the report lists them all. One file in the run's artifacts,
// written whole.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Remark = { scope: string; text: string };
/** The scope of a remark about the whole change rather than one pull request. */
export const WHOLE = 'whole change';

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'remarks.json');

export function remarks(): Remark[] {
  return existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Remark[]) : [];
}

/** A remark is read on GitHub: a path of this machine becomes one inside the run, or the repository. */
function readable(text: string): string {
  const places: [string | undefined, string][] = [[process.env.ARTIFACTS_DIR, ''], [process.cwd(), ''], [process.env.HOME, '~/']];
  return places.reduce((said, [path, to]) => (path ? said.replaceAll(`${path}/`, to) : said), text.trim());
}

const markdown = () => join(process.env.ARTIFACTS_DIR ?? '', 'remarks.md');

/** Adds remarks once each: an iteration Archon replays adds nothing twice. One step writes at a time. */
export function addRemarks(scope: string, texts: string[]) {
  const all = remarks();
  const fresh = [...new Set(texts.map(readable))].filter(text => text && !all.some(r => r.scope === scope && r.text === text));
  // remarks.md follows the JSON, also after a run stopped between the two writes.
  if (!fresh.length && (existsSync(markdown()) || !all.length)) return;
  save([...all, ...fresh.map(text => ({ scope, text }))]);
}

/** Takes these remarks back: they no longer hold. */
export function dropRemarks(gone: Remark[]) {
  const all = remarks();
  const kept = all.filter(r => !gone.some(g => g.scope === r.scope && readable(g.text) === r.text));
  if (kept.length < all.length) save(kept);
}

function save(next: Remark[]) {
  mkdirSync(process.env.ARTIFACTS_DIR ?? '', { recursive: true });
  writeFileSync(`${file()}.tmp`, JSON.stringify(next, null, 2));
  renameSync(`${file()}.tmp`, file());
  const byScope = [...new Set(next.map(r => r.scope))].map(s => `## ${s}\n\n${next.filter(r => r.scope === s).map(r => `- ${r.text}`).join('\n')}\n`);
  writeFileSync(markdown(), byScope.join('\n'));
}
