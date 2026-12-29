// Applies the step `pick` gave out: what the agent reported, checked against git and GitHub, or
// what a script found. The rules are .shared/flow.ts's; this script reads the checkout for them
// and does what they ask: undoes a step, amends the plan, leaves open remarks.
import { appendFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, runId } from 'archon:script';
import { branchFor, localBranches, remoteBranches } from '../../.shared/branches.ts';
import { applyAuthor, applyDecision, applyValidation, applyWatch, reviewReopened, type Applied, type AuthorResult, type Decision, type Facts, type Leave, type Validation, type Watched } from '../../.shared/flow.ts';
import { changedFiles, cleanUp, commitOf, currentBranch, forkPoint, git, keepUndone, refsOf, restore, stackProblem } from '../../.shared/git-stack.ts';
import { branchesOf, type Journal, read, type Step, write } from '../../.shared/journal.ts';
import { nameOf } from '../../.shared/lite.ts';
import { expiredLogin } from '../../.shared/logins.ts';
import { latestOutput } from '../../.shared/outcomes.ts';
import { appendProgress } from '../../.shared/progress.ts';
import { confirmPublished, SEEN, SEEN_NEXT, writeReport } from '../../.shared/pull-requests.ts';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { addRemarks, dropRemarks, remarks } from '../../.shared/remarks.ts';
import { reviewEnd, reviewTask } from '../../.shared/review.ts';

const given = <T>(name: string): T | null => {
  const text = input(name);
  return text && text !== 'null' ? (JSON.parse(text) as T) : null;
};

function facts(journal: Journal, step: Step): Facts {
  const before = step.before ?? {};
  const branches = branchesOf(journal).filter(branch => before[branch]);
  const top = branches.at(-1) ?? '';
  const now = refsOf(branches);
  const moved = branches.some(branch => before[branch] !== now[branch]);
  let problem = stackProblem(journal.base, branches, top);
  // A fix of what CI, a bot or a late scenario said is pushed by the step that made it.
  if (!problem && (step.kind === 'publish' || (journal.stage === 'publish' && moved))) ({ problem, open: journal.open } = confirmPublished(journal, input('task_key')));
  const seen = { problem, moved, files: changedFiles(before[top] ?? '', now[top] ?? ''), tips: branches.map(branch => now[branch] ?? '') };
  if (step.kind === 'review') return { ...seen, review: reviewEnd(reviewTask(step.pr ?? 0)) };
  // An author that settled a conflict with the base branch moved the whole stack onto its new commit.
  if (!problem && journal.stage === 'publish') journal.base = forkPoint(journal.base, commitOf(`refs/heads/${branches[0]}`));
  return seen;
}

/** The author's answer; a step that failed because a login has expired says so, whether the author saw it or not. */
function answered(step: Step, seen: Facts): AuthorResult | null {
  const result = given<AuthorResult>('author') ?? given<AuthorResult>('author_lite');
  if (!result || result.sign_in.trim()) return result;
  const failed = result.status !== 'done' || Boolean(seen.review?.problem) || (Boolean(seen.problem) && step.kind !== 'unit');
  return failed ? { ...result, sign_in: expiredLogin() } : result;
}

/** How the author of a lite run splits its task, with a free branch for each pull request to come: the first one's name with a number. */
function partsOf(journal: Journal, { name = '', later = [] }: AuthorResult): Facts['parts'] {
  const names = later.filter(each => each.trim()).map(nameOf);
  const taken = new Set(names.length ? localBranches() : []);
  try {
    if (names.length) for (const branch of remoteBranches()) taken.add(branch);
  } catch (error) {
    // A name GitHub has already is refused at the push, and an expired login is asked for there.
    console.error(`Warning, not an error: the branches on GitHub could not be listed: ${error}`);
  }
  const first = journal.prs[0]?.branch ?? '';
  return { name: name.trim() && nameOf(name), later: names.map(each => ({ name: each, branch: branchFor({ name: each, branch: first }, input('task_key'), taken) })) };
}

/** Records a change of the plan an independent decision made, where every later step reads it. */
function amend(step: Step, amendment: string) {
  const dir = process.env.ARTIFACTS_DIR ?? '';
  const where = step.stuck?.unit ?? step.stuck?.kind ?? step.kind;
  const change = `\n(changed at implementation, ${where}: ${amendment})\n`;
  if (readFileSync(join(dir, 'doc.md'), 'utf8').includes(change)) return;
  appendFileSync(join(dir, 'doc.md'), change);
  appendFileSync(join(dir, 'deviations.md'), `- ${where}: ${amendment}\n`);
}

function apply(journal: Journal, step: Step): Leave[] {
  const act = (applied: Applied, undone: Step) => {
    if (applied.amend?.trim()) amend(step, applied.amend.trim());
    if (!applied.undo) return applied.remarks;
    const before = undone.before ?? {};
    const top = Object.keys(before).at(-1) ?? '';
    const kept = keepUndone(`refs/ew/undone/${runId()}/${number}`, before);
    if (kept.length) appendFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'undone.md'), `- The step ${undone.kind} ${undone.unit ?? ''} was cut short; what it had made is kept in the run's repository: ${kept.join(', ')}\n`);
    cleanUp();
    // A checkout left on another branch is no reason to take back what is committed.
    if (commitOf(`refs/heads/${top}`) && currentBranch() !== top) git('checkout', '--quiet', top);
    const back = applied.undo === 'all' || Boolean(stackProblem(journal.base, Object.keys(before), top));
    if (back) restore(before, top);
    if (undone.kind !== 'review' || !(back || kept.some(ref => /\/(uncommitted|head)$/.test(ref)))) return applied.remarks;
    const why = back ? 'Its branches no longer stood on each other, so all its fixes were taken back' : 'Some of its fixes may not be on the branches, so what they were for is listed as open';
    const now = { problem: '', moved: false, files: [], tips: Object.values(refsOf(Object.keys(before))), review: reviewEnd(reviewTask(undone.pr ?? 0), back) };
    return reviewReopened(journal, undone, now, `${applied.why ? `${applied.why.replace(/[.\s]+$/, '')}. ` : ''}${why}. They are kept only in the repository of the run: ${kept.join(', ')}`);
  };
  switch (step.kind) {
    case 'consult':
      return act(applyDecision(journal, step, given<Decision>('decided')), step.stuck as Step);
    case 'validate': {
      const qa = given<{ ran: boolean; problem: string; reason: string }>('qa');
      const file = join(QA_DIR(), 'results.json');
      // A round that did not run says nothing: the file then holds the results of an earlier one.
      const results = qa?.ran && existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as NonNullable<Validation['qa']>['results']) : [];
      const signIn = qa?.problem === 'sign-in' ? `Blind QA could not sign in with its test accounts (qa_login_test): ${qa.reason}` : '';
      return applyValidation(journal, step, { qa: qa && { problem: [qa.problem, qa.reason].filter(Boolean).join(': '), sign_in: signIn, results }, requirements: given<NonNullable<Validation['requirements']>>('requirements') });
    }
    case 'watch':
      return applyWatch(journal, step, given<Watched>('watched') ?? { red: [], comments: 0, unsure: [], remarks: ['Watching CI and the bots did not report.'], sign_in: '' });
    // The pause stays the step under way until its answer reaches `pick`.
    case 'ask':
      return [];
    case 'finish':
      journal.step = null;
      return [];
    default: {
      const seen = facts(journal, step);
      const result = answered(step, seen);
      if (journal.lite && step.kind === 'unit' && result) seen.parts = partsOf(journal, result);
      // By their numbers in the step's text, before new ones join the list.
      if (result?.settled.length) dropRemarks(remarks().filter((_, i) => result.settled.includes(i + 1)));
      return act(applyAuthor(journal, step, result, seen), step);
    }
  }
}

const journal = read();
const number = Number(input('number'));
// A step Archon runs again after it was applied changes nothing twice.
if (journal.step && number > journal.applied) {
  journal.applied = number;
  // The remarks first: cut off before the journal is written, the step is applied again, and a
  // remark that is there already is not added twice.
  for (const { scope, text } of apply(journal, journal.step)) addRemarks(scope, [text]);
  write(journal);
  appendProgress(journal);
  // Comments count as seen once the watch that found them is recorded.
  if (existsSync(SEEN_NEXT())) renameSync(SEEN_NEXT(), SEEN());
}
// Read from the listing: a binding to a report that failed would fail this step with it.
const report = latestOutput('work.report') as Parameters<typeof writeReport>[0] | null;
if (report) writeReport(report);
emit({ finished: journal.stage === 'finished' });
