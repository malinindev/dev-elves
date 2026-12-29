// Chooses the next step (.shared/flow.ts holds the rules) and gets the checkout ready for it: makes
// the branch of a pull request that starts, gives the author the MCP servers that answer, starts QA's
// app while the last pull request is reviewed, and writes down the step before it runs. A step the
// run was cut off in is given again.
import { emit, input, runId } from 'archon:script';
import { noteBranches } from '../../.shared/checkout.ts';
import { ownBranch } from '../../.shared/earlier-run.ts';
import { answer, lookFirst, needsLook, nextStep } from '../../.shared/flow.ts';
import { clearAway, commitOf, currentBranch, git, isClean, midOperation, refsOf } from '../../.shared/git-stack.ts';
import { branchesOf, type Journal, read, type Step, write } from '../../.shared/journal.ts';
import { expiredLogin } from '../../.shared/logins.ts';
import { giveServers, goOnWithout } from '../../.shared/mcp.ts';
import { appendProgress } from '../../.shared/progress.ts';
import { hasReport } from '../../.shared/pull-requests.ts';
import { appsBegun, startApps } from '../../.shared/qa-app.ts';
import { addRemarks } from '../../.shared/remarks.ts';
import { situation, stepText } from '../../.shared/step-text.ts';

const AUTHOR = ['unit', 'review', 'fix-validation', 'publish', 'fix-delivery'];

/** The checkout an author's step starts from: clean, on its pull request's branch or the top one. */
function prepare(journal: Journal, step: Step) {
  if (step.before) return;
  if (midOperation() || !isClean()) clearAway(`${runId()}/before-${journal.number + 1}`, process.env.ARTIFACTS_DIR ?? '', 'before a step of the author');
  const branches = branchesOf(journal);
  if (step.kind === 'unit') {
    const at = step.pr ?? 0;
    const branch = branches[at] ?? '';
    if (!commitOf(`refs/heads/${branch}`)) git('branch', branch, at ? `refs/heads/${branches[at - 1]}` : journal.base);
  }
  step.before = refsOf(branches);
  // Written before the checkout leaves its own branch: a run that is cancelled leaves it where it stands.
  noteBranches(ownBranch(), branches);
  const top = Object.keys(step.before).at(-1) ?? '';
  if (top && currentBranch() !== top) git('checkout', '--quiet', top);
}

const journal = read();
if (journal.step?.kind === 'ask' && input('answered')) {
  for (const { scope, text } of answer(journal, input('answered') !== 'stop', Date.now())) addRemarks(scope, [text]);
}
// A step still written down was given to a step of Archon that never recorded its result.
const interrupted = Boolean(journal.step) && journal.step?.kind !== 'ask' && journal.number > journal.applied;
let step = nextStep(journal, Date.now());
if (needsLook(journal, step)) step = lookFirst(step);
if (AUTHOR.includes(step.kind)) {
  prepare(journal, step);
  if (input('answered') === 'without') goOnWithout(input('required_mcp'));
  const question = await giveServers(input('required_mcp'));
  if (question) step = { kind: 'ask', attempt: 1, consulted: false, note: question, stuck: step };
}
const judges = (each: Step) => each.kind === 'validate' && (each.requirements === null || (each.requirements ?? []).length > 0);
// Codex does these itself, and Archon ends the whole loop when it cannot: its login is asked for before.
if (step.kind === 'consult' || judges(step)) {
  const expired = expiredLogin();
  if (expired) step = { kind: 'ask', attempt: 1, consulted: false, note: expired, stuck: step };
}
const author = AUTHOR.includes(step.kind);
if (step.kind === 'consult' && step.stuck) step.stuck.before ??= refsOf(branchesOf(journal));
journal.step = step;
journal.number += 1;
write(journal);
appendProgress(journal);
// QA's apps start while the last pull request is reviewed. A start that fails is QA's to tell: it starts them itself then.
if (step.kind === 'review' && step.pr === journal.prs.length - 1 && journal.scenarios.length && !appsBegun()) {
  await startApps({ apps: input('qa_apps'), command: input('qa_start_command'), ready_path: input('qa_ready_path'), seed: input('qa_seed_command'), base: journal.base, login: input('qa_login_test'), users: input('qa_users') });
}
const settings = {
  title_language: input('title_language'), task_key: input('task_key'), stack: input('stack'), after_fix: input('commit_checks'),
  before_review: input('final_checks').trim() || input('commit_checks'), advisory: input('advisory_checks'),
};
const judge = judges(step);
emit({
  number: journal.number,
  kind: author ? 'author' : step.kind,
  lite: journal.lite,
  step: [step.kind, step.unit ?? (step.kind === 'review' ? journal.prs[step.pr ?? 0]?.name : '') ?? ''].filter(Boolean).join(' '),
  task: author ? stepText(journal, step, interrupted, settings) : step.kind === 'consult' ? situation(journal, step, settings) : '',
  scenarios: (step.scenarios ?? []).join(','),
  qa: step.kind === 'validate' && (step.scenarios ?? []).length > 0,
  judge,
  requirements: judge && step.requirements ? step.requirements.map(id => `- ${id}, not met before the fix: ${journal.requirements[id]?.evidence ?? 'no evidence was given'}`).join('\n') : '',
  // Beside the wait for CI, or at the end of a run that never came to it.
  report: step.kind === 'watch' || (step.kind === 'finish' && !hasReport()),
  question: step.kind !== 'ask' ? '' : step.stuck ? `${step.note}\n\nThe run waits here and goes on from the same place once this is done.` : 'This task has run for 48 hours and is not finished. Go on? Its branches and journal stay as they are until you answer.',
  base: journal.base,
});
