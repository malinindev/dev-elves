// Once the work is over: the open remarks the journal holds, which pull requests stay drafts, QA's videos and screenshots on the
// bottom pull request, and the "Open remarks" section of every description. A pull request of a
// stack gets its own remarks, the top one also those about the whole change. The rest of each
// description stays as it is.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { drafts, leftovers } from '../../.shared/flow.ts';
import { read } from '../../.shared/journal.ts';
import { stopApp } from '../../.shared/qa-app.ts';
import { gh, published, type Published, setDrafts } from '../../.shared/pull-requests.ts';
import { addRemarks, remarks, WHOLE } from '../../.shared/remarks.ts';
import { removeCopy } from '../../.shared/review-job.ts';

const HEADING = '## Open remarks';
const artifacts = process.env.ARTIFACTS_DIR ?? '';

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

/** Attaches QA's videos and screenshots, each content once; returns what went wrong. */
function attach(bottom: Published): string {
  const qa = join(artifacts, 'qa');
  const registry = join(artifacts, 'ship', 'attached.json');
  const attached = existsSync(registry) ? (JSON.parse(readFileSync(registry, 'utf8')) as string[]) : [];
  const files = (existsSync(qa) ? readdirSync(qa) : [])
    .filter(f => /\.(webm|png)$/.test(f) && lstatSync(join(qa, f)).isFile())
    .map(f => ({ file: join(qa, f), digest: createHash('sha256').update(readFileSync(join(qa, f))).digest('hex') }))
    .filter(f => !attached.includes(f.digest));
  const errors: string[] = [];
  // gh attaches at most 50 files per command.
  for (let i = 0; i < files.length; i += 40) {
    const batch = files.slice(i, i + 40);
    const done = gh('pr', 'edit', bottom.url, ...batch.flatMap(f => ['--attach', f.file]));
    if (done.ok) attached.push(...batch.map(f => f.digest));
    else errors.push(done.error);
  }
  writeFileSync(registry, JSON.stringify(attached));
  return errors.join('; ');
}

/** Writes each pull request's remarks into its description; returns those it could not. */
function syncRemarks(prs: Published[]): string[] {
  const all = remarks();
  const names = prs.map(pr => pr.name);
  return prs.flatMap((pr, i) => {
    const top = i === prs.length - 1;
    const own = all.filter(r => prs.length === 1 || r.scope === pr.name || (top && !names.includes(r.scope)));
    const view = gh('pr', 'view', pr.url, '--json', 'body', '--jq', '.body');
    if (!view.ok) return [`${pr.url}: ${view.error}`];
    const next = withRemarks(view.out, own.map(r => r.text));
    if (next.trimEnd() === view.out.trimEnd()) return [];
    const file = join(artifacts, 'ship', `body-${i + 1}.md`);
    writeFileSync(file, next);
    const edit = gh('pr', 'edit', pr.url, '--body-file', file);
    return edit.ok ? [] : [`${pr.url}: ${edit.error}`];
  });
}

if (import.meta.main) {
  const journal = read();
  // One scope at a time: a remark goes to the pull request it is about.
  for (const { scope, text } of leftovers(journal)) addRemarks(scope, [text]);
  removeCopy();
  stopApp();
  const prs = published();
  setDrafts(drafts(journal, true), journal.open);
  const unattached = prs[0] ? attach(prs[0]) : '';
  if (unattached) addRemarks(WHOLE, [`QA's videos could not be attached: ${unattached}`]);
  const failed = syncRemarks(prs);
  for (const line of failed) console.error(`The open remarks could not be written into ${line}`);
  emit({ published: prs.length > 0, failed });
}
