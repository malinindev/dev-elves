// Chooses the next step (.shared/flow.ts holds the rules) and gets the checkout ready for it: takes
// a finished background review, starts the next one, makes the branch of a pull request that
// starts, waits for the MCP servers the plan needs, and writes down the step before it runs. A step
// the run was cut off in is given again.
import { emit, input } from 'archon:script';
import { answer, applyReview, type Leave, lookFirst, needsLook, nextStep, reviewToStart } from '../../.shared/flow.ts';
import { cleanUp, commitOf, currentBranch, git, isClean, midOperation, refsOf } from '../../.shared/git-stack.ts';
import { branchesOf, type Journal, read, type Step, write } from '../../.shared/journal.ts';
import { awaitPlanned } from '../../.shared/mcp.ts';
import { addRemarks } from '../../.shared/remarks.ts';
import { reviewState, startReview, stopReview } from '../../.shared/review-job.ts';
import { roundGoal } from '../../.shared/review-loop.ts';
import { reviewRequest, situation, stepText } from '../../.shared/step-text.ts';

const AUTHOR = ['unit', 'fix-checks', 'advice', 'fix-review', 'fix-validation', 'publish', 'fix-delivery'];
const leave = (left: Leave[]) => {
  for (const { scope, text } of left) addRemarks(scope, [text]);
};

/** Takes the background review when it is over or died without a result. */
function collectReview(journal: Journal) {
  const { job } = journal;
  if (!job) return;
  const found = reviewState(job);
  if (found.state === 'running') return;
  if (found.state === 'lost') stopReview(job);
  leave(applyReview(journal, found.state === 'over' ? found.reviewed : null));
}

function startDueReview(journal: Journal) {
  const key = reviewToStart(journal);
  const loop = journal.loops[key];
  if (!loop) return;
  const { commit, scope, goal } = reviewRequest(journal, key, commitOf);
  Object.assign(loop, { scope, goal });
  try {
    journal.job = startReview({ task: key, profile: loop.profile, base: journal.base, scope, goal: roundGoal(loop), context_files: ['doc.md', 'qa/decisions.md'] }, commit);
  } catch (error) {
    // A review that cannot start is one that died: tried again, then left as a remark.
    console.error(error instanceof Error ? error.message : String(error));
    journal.job = { key, dir: '', pid: 0, started: Date.now(), outdated: false };
    leave(applyReview(journal, null));
  }
}

/** The checkout an author's step starts from: clean, on its pull request's branch or the top one. */
function prepare(journal: Journal, step: Step) {
  if (step.before) return;
  if (midOperation() || !isClean()) cleanUp();
  const branches = branchesOf(journal);
  if (step.kind === 'unit') {
    const at = step.pr ?? 0;
    const branch = branches[at] ?? '';
    if (!commitOf(`refs/heads/${branch}`)) git('branch', branch, at ? `refs/heads/${branches[at - 1]}` : journal.base);
  }
  step.before = refsOf(branches);
  const top = Object.keys(step.before).at(-1) ?? '';
  if (top && currentBranch() !== top) git('checkout', '--quiet', top);
}

const journal = read();
if (journal.step?.kind === 'ask' && input('answered')) {
  leave(answer(journal, input('answered') === 'continue', Date.now()));
  if (journal.stopped && journal.job) {
    stopReview(journal.job);
    journal.job = null;
  }
}
collectReview(journal);
// A step still written down was given to a step of Archon that never recorded its result.
const interrupted = Boolean(journal.step) && journal.number > journal.applied;
let step = nextStep(journal, Date.now());
if (needsLook(journal, step)) step = lookFirst(step);
const author = AUTHOR.includes(step.kind);
if (author) {
  prepare(journal, step);
  const down = await awaitPlanned(journal.mcp_down);
  journal.mcp_down = [...new Set([...journal.mcp_down, ...down])];
  if (down.length) console.error(`Warning, not an error: the plan needs these MCP servers, and they do not answer: ${down.join(', ')}. The author goes on and tries them again.`);
}
// After all that may fail: a review that runs is always written down.
startDueReview(journal);
if (step.stuck) step.stuck.before ??= refsOf(branchesOf(journal));
journal.step = step;
journal.number += 1;
write(journal);
const settings = { title_language: input('title_language'), task_key: input('task_key') };
const judge = step.kind === 'validate' && (step.requirements === null || (step.requirements ?? []).length > 0);
emit({
  number: journal.number,
  kind: author ? 'author' : step.kind,
  step: [step.kind, step.unit ?? step.key ?? ''].filter(Boolean).join(' '),
  task: author ? stepText(journal, step, interrupted, settings) : step.kind === 'consult' ? situation(journal, step, settings) : '',
  prs: step.kind === 'check' ? JSON.stringify(step.prs ?? []) : '[]',
  scenarios: (step.scenarios ?? []).join(','),
  qa: step.kind === 'validate' && (step.scenarios ?? []).length > 0,
  judge,
  requirements: judge && step.requirements ? step.requirements.map(id => `- ${id}, not met before the fix: ${journal.requirements[id]?.evidence ?? 'no evidence was given'}`).join('\n') : '',
  base: journal.base,
});
