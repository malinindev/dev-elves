// Goes on with the work of an earlier run in this one, which may be on a newer version of the
// pack: `archon workflow resume` keeps the version a run began with. Archon hands over the earlier
// run's checkout and the folder of its artifacts (`--adopt`); this module copies the plan, the
// journal and all the journal names, so what was built, reviewed and checked is not done again.
// skills/_shared/continue-run.ts readies the checkout for Archon and starts such a run.
import { appendFileSync, cpSync, existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { goOn, leftovers } from './flow.ts';
import { cleanUp, commitOf, currentBranch, git, isClean, keepUndone } from './git-stack.ts';
import { branchesOf, type Journal } from './journal.ts';
import { dropRemarks } from './remarks.ts';
import type { Round } from './qa-lanes.ts';
import { removeCopy, reviewState, stopReview } from './review-job.ts';

/** The earlier run's artifacts, or '' in a run that began by itself. */
export const earlierRun = () => process.env.ADOPTED_RUN_DIR ?? '';
/** Whether a run got as far as a reviewed plan. */
export const hasPlan = (run: string) => Boolean(run) && existsSync(join(run, 'plan', 'approved-doc.md'));
/** The runs this one goes on from, the first one first, for the table of time and cost. */
export const EARLIER_RUNS = 'earlier-runs.json';
/** Where the checkout stood before continue-run.ts put it on the branch Archon asks for. */
export const HEAD_FILE = 'checkout-head';

// Not taken over: Archon's own files, the reviewers' checkout, what the browser and the apps left,
// and what is written anew at the end.
const OWN = ['.archon', 'review-copy', 'browser', 'qa-runtime', 'report.md', 'timing.md', HEAD_FILE];

/** Keeps what is not committed where the next step, which starts from a clean checkout, does not lose it. */
function setAside(from: string, to: string) {
  if (isClean()) return;
  const kept = keepUndone(`refs/ew/undone/${basename(from)}`, {});
  appendFileSync(join(to, 'undone.md'), `- What was not committed when run ${basename(from)} ended is kept in the run's repository: ${kept.join(', ')}\n`);
}

/** Puts HEAD back on the branch the earlier run was stopped on; its files and index are as they were. */
function restoreHead(from: string, to: string, journal: Journal) {
  const branches = branchesOf(journal);
  if (branches.includes(currentBranch())) return;
  const file = join(from, HEAD_FILE);
  const head = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (branches.includes(head)) return void git('symbolic-ref', 'HEAD', `refs/heads/${head}`);
  if (head && commitOf(head)) return void git('update-ref', '--no-deref', 'HEAD', head);
  // Nobody wrote down where it stood: the work not committed cannot be told from the branch's.
  setAside(from, to);
  cleanUp();
  const top = branches.filter(branch => commitOf(`refs/heads/${branch}`)).at(-1);
  if (top) git('checkout', '--quiet', top);
}

/** Every JSON file under `dir`, but those of installed packages. */
function jsonFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : jsonFiles(path);
    return entry.isFile() && entry.name.endsWith('.json') ? [path] : [];
  });
}

/**
 * QA that ended, in a run stopped before its result was recorded, is opened again: its testers find
 * nothing left to do and it gives the same result. Told by the time: the journal was last written
 * just before that round. One whose start failed (`judged`) has the results of a round before it.
 */
function reopenQa(from: string, to: string, journal: Journal) {
  const [round, written] = [join(from, 'qa', 'round.json'), join(from, 'journal.json')];
  if (journal.step?.kind !== 'validate' || !existsSync(round) || statSync(round).mtimeMs < statSync(written).mtimeMs) return;
  const last = JSON.parse(readFileSync(round, 'utf8')) as Round;
  if (last.judged) writeFileSync(join(to, 'qa', 'round.json'), JSON.stringify({ ...last, finished: false } satisfies Round, null, 2));
}

/**
 * Takes over the run whose artifacts are in `from`; without a reviewed plan, only a draft of one:
 * the specification alone (`spec`), laid out for a plan that never began, is no draft, and then the
 * one that run was given itself still is.
 */
export function takeOver(from: string, to: string, spec: string, now: number): { planned: boolean; base: string } {
  const earlier = join(from, EARLIER_RUNS);
  const runs = existsSync(earlier) ? (JSON.parse(readFileSync(earlier, 'utf8')) as string[]) : [];
  // Written last: with it, this run has all there was to take.
  const taken = () => writeFileSync(join(to, EARLIER_RUNS), JSON.stringify([...runs, basename(from)]));
  if (!hasPlan(from)) {
    const draft = ['doc.md', 'draft.md'].map(name => join(from, name)).find(path => existsSync(path) && readFileSync(path, 'utf8') !== spec);
    if (draft) cpSync(draft, join(to, 'draft.md'));
    taken();
    return { planned: false, base: '' };
  }
  const file = join(from, 'journal.json');
  const before = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Journal) : null;
  const job = before?.job;
  // A review that is over is taken; one that runs reads the earlier run's files, and starts anew.
  const reviewed = Boolean(job && reviewState(job).state === 'over');
  if (job && !reviewed) stopReview(job);
  removeCopy(from);
  const skipped = (path: string) => OWN.includes(relative(from, path)) || relative(from, path) === EARLIER_RUNS;
  cpSync(from, to, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true, filter: path => !skipped(path) });
  // The recorded tests name the addresses of the apps, so the apps keep their ports.
  const apps = join('qa-runtime', 'apps.json');
  if (existsSync(join(from, apps))) cpSync(join(from, apps), join(to, apps), { recursive: true });
  for (const path of jsonFiles(to)) {
    const text = readFileSync(path, 'utf8');
    if (!text.includes(from)) continue;
    const { atime, mtime } = statSync(path);
    writeFileSync(path, text.replaceAll(from, to));
    utimesSync(path, atime, mtime);
  }
  if (!before) {
    taken();
    return { planned: true, base: '' };
  }
  restoreHead(from, to, before);
  reopenQa(from, to, before);
  const journal = JSON.parse(readFileSync(join(to, 'journal.json'), 'utf8')) as Journal;
  // Said at the end of the earlier run, and said again at the end of this one if it still holds.
  dropRemarks(leftovers(journal));
  if (!reviewed) journal.job = null;
  goOn(journal, now);
  if (!journal.step) setAside(from, to);
  writeFileSync(join(to, 'journal.json'), JSON.stringify(journal, null, 2));
  taken();
  return { planned: true, base: journal.base };
}
