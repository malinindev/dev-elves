// What a revision changed since the version the person saw: the diff against the copy the
// snapshot step kept, saved as `<name>.diff`, and the items (R, AE, KTD, U IDs) it touches.
// Empty when this round was not a revision.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { emit, input } from 'archon:script';

const document = join(process.env.ARTIFACTS_DIR ?? '', input('document'));
const previous = document.replace(/\.md$/, '.prev.md');
const diffFile = document.replace(/\.md$/, '.diff');
// An item starts on a line that opens with its ID: "R3.", "- **AE2**", "### U4:", "| KTD1 |".
const ITEM = /^\s*(?:#+\s*|[-*+]\s+|\d+\.\s+|\|\s*)?(?:\*\*|__)?\s*((?:R|AE|KTD|U)\d+)\b/;
// Any other heading ends the item above it: text under "## Scope" belongs to no item.
const HEADING = /^\s*#/;

// Run beside the files, so the diff names them as a person sees them in the run's artifacts.
const diff = (unified: number) =>
  spawnSync('git', ['diff', '--no-index', '--no-color', `--unified=${unified}`, basename(previous), basename(document)], {
    cwd: dirname(document),
    encoding: 'utf8',
  }).stdout;

/** The ID of the item that holds a line: the nearest line at or above it that opens an item. */
function owner(lines: string[], index: number): string | null {
  for (let i = Math.min(index, lines.length - 1); i >= 0; i--) {
    const id = ITEM.exec(lines[i])?.[1];
    if (id) return id;
    if (HEADING.test(lines[i])) return null;
  }
  return null;
}

const start = (lines: string[], id: string) => lines.findIndex((line) => ITEM.exec(line)?.[1] === id);

/** The changed items in document order, and whether text outside numbered items changed too. */
function changedItems(): { items: string[]; outside: boolean } {
  const before = readFileSync(previous, 'utf8').split('\n');
  const after = readFileSync(document, 'utf8').split('\n');
  const ids = new Set<string>();
  for (const hunk of diff(0).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [oldStart, oldCount, newStart, newCount] = [hunk[1], hunk[2] ?? '1', hunk[3], hunk[4] ?? '1'].map(Number);
    // A blank line belongs to no item: one between two items says nothing about either.
    for (let i = 0; i < newCount; i++) if (after[newStart - 1 + i]?.trim()) ids.add(owner(after, newStart - 1 + i) ?? '');
    for (let i = 0; i < oldCount; i++) if (before[oldStart - 1 + i]?.trim()) ids.add(owner(before, oldStart - 1 + i) ?? '');
  }
  const outside = ids.delete('');
  // A removed item sits where it stood in the version the person saw.
  const position = (id: string) => (start(after, id) >= 0 ? start(after, id) : start(before, id));
  return { items: [...ids].sort((a, b) => position(a) - position(b)), outside };
}

if (!existsSync(previous)) {
  emit({ line: '' });
} else {
  const full = diff(3);
  writeFileSync(diffFile, full);
  const { items, outside } = changedItems();
  const where = `the diff is in ${basename(diffFile)} of this run`;
  const also = outside ? ', and text outside numbered items' : '';
  if (!full.trim()) emit({ line: 'Nothing changed since the version you saw.' });
  else if (items.length) emit({ line: `Changed since the version you saw: ${items.join(', ')}${also}; ${where}.` });
  else emit({ line: `Changed since the version you saw, outside numbered items; ${where}.` });
}
