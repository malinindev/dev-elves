// Once the work is over: the open remarks the journal holds, which pull requests stay drafts, QA's
// videos of the main scenarios on the bottom pull request, each under its scenario's name, the "Open
// remarks" section of every description, and the report. A pull request of a stack gets its own
// remarks, the top one also those about the whole change. The rest of each description stays as it is.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { drafts, leftovers } from '../../.shared/flow.ts';
import { type Journal, read, type Scenario } from '../../.shared/journal.ts';
import { MISSING_FILES, stopApp } from '../../.shared/qa-app.ts';
import { gh, published, type Published, readReport, setDrafts, type Told } from '../../.shared/pull-requests.ts';
import { videoOf } from '../../.shared/qa-video.ts';
import { addRemarks, type Remark, remarks, WHOLE } from '../../.shared/remarks.ts';

const REMARKS = '## Open remarks';
const VIDEOS = '## QA videos';
/** A reviewer watches a few. A scenario on two devices has two. */
const VIDEOS_AT_MOST = 3;
const artifacts = process.env.ARTIFACTS_DIR ?? '';

/** The description with this section replaced, or dropped when it has no lines. */
export function withSection(body: string, heading: string, lines: string[]): string {
  const all = body.replace(/\r\n/g, '\n').split('\n');
  const start = all.findIndex(line => line.trim() === heading);
  const end = start < 0 ? -1 : all.findIndex((line, i) => i > start && /^#{1,2} /.test(line));
  const kept = start < 0 ? all : [...all.slice(0, start), ...(end < 0 ? [] : all.slice(end))];
  const rest = kept.join('\n').trimEnd();
  return lines.length ? `${rest}\n\n${heading}\n\n${lines.join('\n')}\n` : `${rest}\n`;
}

/** Remarks folded under a line that counts them. */
export const folded = (texts: string[]): string[] =>
  texts.length ? ['<details>', `<summary>${texts.length === 1 ? 'One point' : `${texts.length} points`} of the finished code still open; a reviewer decides on each</summary>`, '', ...texts.map(t => `- ${t}`), '', '</details>'] : [];

/** A scenario's name over its video. */
const nameOf = (s: Scenario) => `**${s.title}**${s.device === 'desktop' ? '' : ` (${s.device})`}`;
/** The main scenarios that pass and have a video, the most important first. */
const filmed = (journal: Journal) => journal.scenarios.filter(s => s.main && s.status === 'pass').sort((a, b) => (a.place ?? 0) - (b.place ?? 0)).map(s => ({ scenario: s, file: videoOf(s) })).filter(v => existsSync(v.file));

/**
 * Puts the videos into the description: `gh` uploads each file the body names and rewrites its
 * place into the uploaded one. Not done twice for the same videos; returns what went wrong.
 */
function attachVideos(pr: Published, journal: Journal): string {
  const videos = filmed(journal).slice(0, VIDEOS_AT_MOST);
  if (!videos.length) return '';
  const digest = createHash('sha256').update(videos.map(v => `${v.scenario.title}\0${readFileSync(v.file).toString('base64')}`).join('\0')).digest('hex');
  const done = join(artifacts, 'ship', 'attached.json');
  if (existsSync(done) && readFileSync(done, 'utf8') === JSON.stringify([digest])) return '';
  const view = gh('pr', 'view', pr.url, '--json', 'body', '--jq', '.body');
  if (!view.ok) return view.error;
  const body = join(artifacts, 'ship', 'body-videos.md');
  writeFileSync(body, withSection(view.out, VIDEOS, videos.flatMap(({ scenario, file }) => [nameOf(scenario), '', `![](${file})`, ''])));
  const edit = gh('pr', 'edit', pr.url, '--body-file', body, ...videos.flatMap(v => ['--attach', v.file]));
  if (!edit.ok) return edit.error;
  writeFileSync(done, JSON.stringify([digest]));
  return '';
}

/** Writes each pull request's remarks into its description; returns those it could not. */
function syncRemarks(prs: Published[], all: Remark[]): string[] {
  const names = prs.map(pr => pr.name);
  return prs.flatMap((pr, i) => {
    const top = i === prs.length - 1;
    const own = all.filter(r => prs.length === 1 || r.scope === pr.name || (top && !names.includes(r.scope)));
    const view = gh('pr', 'view', pr.url, '--json', 'body', '--jq', '.body');
    if (!view.ok) return [`${pr.url}: ${view.error}`];
    const next = withSection(view.out, REMARKS, folded(own.map(r => r.text)));
    if (next.trimEnd() === view.out.trimEnd()) return [];
    const file = join(artifacts, 'ship', `body-${i + 1}.md`);
    writeFileSync(file, next);
    const edit = gh('pr', 'edit', pr.url, '--body-file', file);
    return edit.ok ? [] : [`${pr.url}: ${edit.error}`];
  });
}

/** The outcome in one line, with CI as the last watch saw it: a repository without CI has no red check either. */
export function outcomeLine(journal: Journal, prs: Published[]): string {
  if (journal.outcome !== 'published' || !prs.length) return `Not published. ${journal.reason}`.trim();
  const ci = journal.red.length ? `CI is red: ${journal.red.map(r => r.name).join(', ')}` : journal.stopped || journal.ci_unsure.length ? 'the state of CI is not known' : journal.not_ours.length ? 'no check is red but those that fail on the base branch too' : 'no CI check is red';
  const held = drafts(journal, true).length;
  return `Published: ${prs.map(pr => pr.url).join(', ')}; ${ci}.${held ? ` ${held === 1 ? 'One is a draft' : `${held} are drafts`}: the open remarks say why.` : ''}`;
}

/** The files QA did not have, each with the scenarios nobody checked for want of it; `missing` is by scenario ID. */
function withoutFiles(journal: Journal, missing: Record<string, string[]>): string {
  const files = new Map<string, Set<string>>();
  for (const s of journal.scenarios.filter(each => each.status === 'blocked')) {
    for (const name of missing[s.id] ?? []) files.set(name, (files.get(name) ?? new Set()).add(`“${s.title}”`));
  }
  return files.size ? `**QA did not have these files, so nobody checked the scenarios that need them:**\n\n${[...files].map(([name, titles]) => `- \`${name}\`: ${[...titles].join(', ')}`).join('\n')}` : '';
}

/** The whole report: short, the result first, and with it what QA could not check for want of a file. */
export function reportText(journal: Journal, prs: Published[], told: Told | null, all: Remark[], missing: Record<string, string[]>): string {
  const state: Record<Scenario['status'], string> = { pass: 'passes', fail: 'does not work', unproven: 'failed, not checked again', blocked: 'not checked', pending: 'not checked', unconfirmed: 'failed, bug not confirmed' };
  const row = (s: Scenario) => `| ${s.title.replaceAll('|', '\\|')} | ${s.device} | ${state[s.status]} |`;
  return [
    '# Report',
    outcomeLine(journal, prs),
    withoutFiles(journal, missing),
    told?.summary.trim() ?? '',
    journal.lite && journal.outcome === 'published' ? 'Nobody checked this change in the running app: it was made by /elf-engineer-lite, which has no QA.' : '',
    ...(told?.person.length ? ['## For a person to do', told.person.map(line => `- ${line}`).join('\n')] : []),
    ...(told?.left_out?.length ? ['## Left out on purpose', told.left_out.map(line => `- ${line}`).join('\n')] : []),
    ...(journal.scenarios.length ? ['## QA scenarios', ['| Scenario | Device | Result |', '| --- | --- | --- |', ...journal.scenarios.map(row)].join('\n')] : []),
    ...(all.length ? [REMARKS, folded(all.map(r => r.text)).join('\n')] : []),
  ].filter(Boolean).join('\n\n').concat('\n');
}

if (import.meta.main) {
  const journal = read();
  // One scope at a time: a remark goes to the pull request it is about.
  for (const { scope, text } of leftovers(journal)) addRemarks(scope, [text]);
  stopApp();
  const prs = published();
  setDrafts(drafts(journal, true), journal.open);
  const unattached = prs[0] ? attachVideos(prs[0], journal) : '';
  if (unattached) console.error(`QA's videos could not be attached: ${unattached}`);
  const failed = syncRemarks(prs, remarks());
  for (const line of failed) console.error(`The open remarks could not be written into ${line}`);
  const told = readReport();
  const report = join(artifacts, 'report.md');
  const noted = join(artifacts, MISSING_FILES);
  writeFileSync(report, reportText(journal, prs, told, remarks(), existsSync(noted) ? JSON.parse(readFileSync(noted, 'utf8')) : {}));
  if (prs[0]) {
    const posted = gh('pr', 'comment', prs[0].url, '--body-file', report);
    if (!posted.ok) console.error(`The report could not be posted on ${prs[0].url}: ${posted.error}`);
  }
  const leftOut = told?.left_out?.length ? `Left out on purpose:\n${told.left_out.map(line => `- ${line}`).join('\n')}` : '';
  const summary = [told?.summary ?? '', leftOut, unattached ? `QA's videos could not be attached to the pull request (${unattached}); they are in qa/videos of the run.` : ''].filter(Boolean).join('\n\n');
  emit({ published: prs.length > 0, qa: !journal.lite, summary, failed });
}
