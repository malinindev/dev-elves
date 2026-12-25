// The run's pull requests as GitHub has them: what the author published is checked here, never
// taken from its answer, and whether each is a draft follows `draftReasons`.
import { spawnSync } from 'node:child_process';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { drafts } from './flow.ts';
import { commitOf } from './git-stack.ts';
import type { Journal } from './journal.ts';
import { paced } from './pace.ts';

/** `name` is the slice's; `base` and `head` are branch names. */
export type Published = { name: string; url: string; number: number; base: string; head: string };
type Remote = { url: string; number: number; title: string; baseRefName: string; headRefOid: string; isCrossRepository: boolean };

const file = () => join(process.env.ARTIFACTS_DIR ?? '', 'ship', 'prs.json');
/** The published pull requests, bottom first. */
export const published = (): Published[] => (existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as Published[]) : []);

/** What the report's agent wrote: the result in words, what is left to a person, and what the change leaves out on purpose (none before 0.19.0). */
export type Told = { summary: string; person: string[]; left_out?: string[] };
const told = () => join(process.env.ARTIFACTS_DIR ?? '', 'ship', 'told.json');
export const readReport = (): Told | null => (existsSync(told()) ? (JSON.parse(readFileSync(told(), 'utf8')) as Told) : null);
export const hasReport = () => existsSync(told());
export function writeReport(report: Told) {
  mkdirSync(join(told(), '..'), { recursive: true });
  writeFileSync(told(), JSON.stringify(report, null, 2));
}

/** The comments seen on earlier watches, and those of the last one until it is recorded. */
export const SEEN = () => join(process.env.ARTIFACTS_DIR ?? '', 'ship', 'seen.json');
export const SEEN_NEXT = () => `${SEEN()}.next`;

/** Runs gh, once more after a failure: GitHub answers with a passing error now and then. */
export function gh(...args: string[]): { ok: boolean; out: string; error: string } {
  const run = () => spawnSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120_000 });
  let done = run();
  if (done.status !== 0) {
    Bun.sleepSync(paced('EW_POLL_MS', 5000));
    done = run();
  }
  return { ok: done.status === 0, out: done.stdout ?? '', error: (done.stderr || done.error?.message || '').trim() };
}

/** The open pull request of this repository from `branch`, or why there is none to read. */
function openFrom(branch: string): Remote | string {
  const asked = gh('pr', 'list', '--head', branch, '--state', 'open', '--json', 'url,number,title,baseRefName,headRefOid,isCrossRepository');
  if (!asked.ok) return `GitHub could not be asked about ${branch}: ${asked.error}`;
  const own = (JSON.parse(asked.out) as Remote[]).filter(pr => !pr.isCrossRepository);
  return own[0] ?? `${branch} has no open pull request.`;
}

/**
 * Checks, from the bottom, that every pull request to publish is open on GitHub with its branch's
 * local commit, on the branch below it, with the task key in its title. Writes those that are to
 * ship/prs.json and sets which are drafts. Returns what is wrong with the first that is not, or ''.
 */
export function confirmPublished(journal: Journal, taskKey: string): { problem: string; open: number } {
  const found: Published[] = [];
  const problem = findOpen(journal, taskKey, found);
  mkdirSync(join(process.env.ARTIFACTS_DIR ?? '', 'ship'), { recursive: true });
  // A push that failed later does not hide the pull requests an earlier one opened.
  if (found.length >= published().length) writeFileSync(file(), JSON.stringify(found, null, 2));
  setDrafts(drafts(journal), found.length);
  return { problem, open: found.length };
}

/**
 * Makes the published pull requests at these places drafts and the others ready, but only the
 * bottom `current`, which have the local code: of what the others hold nothing good is known.
 */
export function setDrafts(held: number[], current: number) {
  for (const [at, pr] of published().entries()) {
    if (at >= current && !held.includes(at)) continue;
    // Not every plan of GitHub has drafts: the open remarks say what fails either way.
    const view = gh('pr', 'view', pr.url, '--json', 'isDraft', '--jq', '.isDraft');
    if (view.ok && view.out.trim() !== String(held.includes(at))) gh('pr', 'ready', pr.url, ...(held.includes(at) ? ['--undo'] : []));
  }
}

function findOpen(journal: Journal, taskKey: string, found: Published[]): string {
  for (const [at, pr] of journal.prs.slice(0, journal.publish_count).entries()) {
    const base = at ? (journal.prs[at - 1]?.branch ?? '') : (process.env.BASE_BRANCH ?? '');
    const remote = openFrom(pr.branch);
    if (typeof remote === 'string') return remote;
    if (remote.headRefOid !== commitOf(`refs/heads/${pr.branch}`)) return `The pull request ${remote.url} is at ${remote.headRefOid.slice(0, 12)}, not at the local commit of ${pr.branch}: the push did not go through.`;
    if (remote.baseRefName !== base) return `The pull request ${remote.url} goes into ${remote.baseRefName}, not into ${base}.`;
    if (taskKey && !remote.title.toLowerCase().includes(taskKey.toLowerCase())) return `The title of ${remote.url}, “${remote.title}”, lacks the task key ${taskKey}.`;
    found.push({ name: pr.name, url: remote.url, number: remote.number, base, head: pr.branch });
  }
  return '';
}
