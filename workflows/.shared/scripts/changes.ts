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
  }
  return null;
}

function changedItems(): string[] {
  const before = readFileSync(previous, 'utf8').split('\n');
  const after = readFileSync(document, 'utf8').split('\n');
  const ids = new Set<string>();
  for (const hunk of diff(0).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)) {
    const [oldStart, oldCount, newStart, newCount] = [hunk[1], hunk[2] ?? '1', hunk[3], hunk[4] ?? '1'].map(Number);
    for (let i = 0; i < newCount; i++) ids.add(owner(after, newStart - 1 + i) ?? '');
    for (let i = 0; i < oldCount; i++) ids.add(owner(before, oldStart - 1 + i) ?? '');
  }
  ids.delete('');
  return [...ids];
}

if (!existsSync(previous)) {
  emit({ line: '' });
} else {
  const full = diff(3);
  writeFileSync(diffFile, full);
  const items = changedItems();
  const where = `the diff is in ${basename(diffFile)} of this run`;
  if (!full.trim()) emit({ line: 'Nothing changed since the version you saw.' });
  else if (items.length) emit({ line: `Changed since the version you saw: ${items.join(', ')}; ${where}.` });
  else emit({ line: `Changed since the version you saw, outside numbered items; ${where}.` });
}
