// Writes the "Open remarks" section of every published pull request's description from the run's
// remarks, once the final check is over: remarks keep coming after publishing (bots that did not
// answer, CI that stayed red, a delivery's last change). A pull request of a stack gets its own
// slice's remarks, the top one also those about the whole change; a single pull request gets them
// all, so a stack that fell back to one loses none. The rest of each description stays as it is.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { remarks, WHOLE } from '../../.shared/remarks.ts';

const HEADING = '## Open remarks';
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const read = <T>(file: string, fallback: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback);

/** The description with its open remarks section replaced, or dropped when there are none. */
export function withRemarks(body: string, texts: string[]): string {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex(line => line.trim() === HEADING);
  const end = start < 0 ? -1 : lines.findIndex((line, i) => i > start && /^#{1,2} /.test(line));
  const kept = start < 0 ? lines : [...lines.slice(0, start), ...(end < 0 ? [] : lines.slice(end))];
  const rest = kept.join('\n').trimEnd();
  if (!texts.length) return `${rest}\n`;
  return `${rest}\n\n${HEADING}\n\nWhat the run could not settle and went on without; a reviewer decides on each.\n\n${texts.map(t => `- ${t}`).join('\n')}\n`;
}

/** Runs gh, once more after a failure. */
function gh(args: string[]) {
  const first = spawnSync('gh', args, { encoding: 'utf8' });
  return first.status === 0 ? first : spawnSync('gh', args, { encoding: 'utf8' });
}

if (import.meta.main) {
  const prs = read<{ url: string }[]>(join(artifacts, 'ship', 'prs.json'), []);
  const slices = read<{ name: string }[]>(join(artifacts, 'plan', 'slices.json'), []);
  const all = remarks();
  const failed: string[] = [];
  let updated = 0;
  prs.forEach((pr, i) => {
    const top = i === prs.length - 1;
    const own = prs.length === 1 ? all : all.filter(r => r.scope === slices[i]?.name || (top && (r.scope === WHOLE || !slices.some(s => s.name === r.scope))));
    const view = gh(['pr', 'view', pr.url, '--json', 'body', '--jq', '.body']);
    if (view.status !== 0) {
      failed.push(`${pr.url}: ${view.stderr.trim()}`);
      return;
    }
    const body = view.stdout.replace(/\n$/, '');
    const next = withRemarks(body, own.map(r => r.text));
    if (next.trimEnd() === body.trimEnd()) return;
    const file = join(artifacts, 'ship', `body-${i + 1}.md`);
    writeFileSync(file, next);
    const edit = gh(['pr', 'edit', pr.url, '--body-file', file]);
    if (edit.status === 0) updated += 1;
    else failed.push(`${pr.url}: ${edit.stderr.trim()}`);
  });
  for (const line of failed) console.error(`The open remarks could not be written into ${line}`);
  emit({ updated, failed });
}
