// Open remarks: what the run could not settle and went on without, instead of stopping for a
// person. Each belongs to one pull request of a stack (its slice name) or to the whole change.
// They go into the "Open remarks" section of the pull requests' descriptions once delivery is over
// (sync-remarks.ts), and the report lists them all. One file in the run's artifacts, written whole.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Remark = { scope: string; text: string };
/** The scope of a remark about the whole change rather than one pull request. */
export const WHOLE = 'whole change';

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'remarks.json');

export function remarks(): Remark[] {
  return existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Remark[]) : [];
}

/**
 * Holds the remarks file for one writer: steps of one layer run at once (a loop's end and the step
 * beside it), and a read-modify-write of each would drop the other's remarks. A lock older than a
 * minute is a step that died holding it.
 */
function locked(write: () => void) {
  const lock = `${file()}.lock`;
  mkdirSync(process.env.ARTIFACTS_DIR ?? '', { recursive: true });
  for (let waited = 0; ; waited += 50) {
    try {
      mkdirSync(lock);
      break;
    } catch {
      if (Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > 60_000) rmSync(lock, { recursive: true, force: true });
      else if (waited > 120_000) throw new Error(`The remarks file stayed locked by another step: ${lock}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    write();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Adds remarks once each: an iteration Archon replays adds nothing twice. */
export function addRemarks(scope: string, texts: string[]) {
  locked(() => {
    const all = remarks();
    const fresh = [...new Set(texts.map(text => text.trim()))].filter(text => text && !all.some(r => r.scope === scope && r.text === text));
    const markdown = join(process.env.ARTIFACTS_DIR ?? '', 'remarks.md');
    // remarks.md follows the JSON, also after a run stopped between the two writes.
    if (!fresh.length && (existsSync(markdown) || !all.length)) return;
    const next = [...all, ...fresh.map(text => ({ scope, text }))];
    writeFileSync(`${file()}.tmp`, JSON.stringify(next, null, 2));
    renameSync(`${file()}.tmp`, file());
    const byScope = [...new Set(next.map(r => r.scope))].map(s => `## ${s}\n\n${next.filter(r => r.scope === s).map(r => `- ${r.text}`).join('\n')}\n`);
    writeFileSync(markdown, byScope.join('\n'));
  });
}
