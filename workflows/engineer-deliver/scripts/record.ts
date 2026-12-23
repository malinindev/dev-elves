// Applies the step `pick` gave out: what the agent reported, checked against git and GitHub, or
// what a script found. The rules are .shared/flow.ts's; this script reads the checkout for them
// and does what they ask: undoes a step, amends the plan, leaves open remarks.
import { appendFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { applyAuthor, applyChecks, applyDecision, applyReplay, applyValidation, applyWatch, unitLeft, type Applied, type AuthorResult, type CheckResult, type Decision, type Facts, type Leave, type Replayed, type Validation, type Watched } from '../../.shared/flow.ts';
import { changedFiles, cleanUp, commitOf, forkPoint, keepUndone, ownChanges, refsOf, restore, stackProblem } from '../../.shared/git-stack.ts';
import { branchesOf, type Journal, read, type Step, write } from '../../.shared/journal.ts';
import { confirmPublished, SEEN, SEEN_NEXT } from '../../.shared/pull-requests.ts';
import { RESULTS_FILE } from '../../.shared/qa-replay.ts';
import { addRemarks } from '../../.shared/remarks.ts';

const given = <T>(name: string): T | null => {
  const text = input(name);
  return text && text !== 'null' ? (JSON.parse(text) as T) : null;
};

function facts(journal: Journal, step: Step): Facts {
  const before = step.before ?? {};
  const branches = branchesOf(journal).filter(branch => before[branch]);
  const top = branches.at(-1) ?? '';
  let problem = stackProblem(journal.base, branches, top);
  if (!problem && step.kind === 'publish') ({ problem, open: journal.open } = confirmPublished(journal, input('task_key')));
  if (problem) return { problem, touched: [], moved: [], files: [], top: before[top] ?? '' };
  const now = refsOf(branches);
  // An author that settled a conflict with the base branch moved the whole stack onto its new commit.
  const base = journal.stage === 'publish' ? forkPoint(journal.base, commitOf(`refs/heads/${branches[0]}`)) : journal.base;
  const [was, is] = [ownChanges(journal.base, before, branches), ownChanges(base, now, branches)];
  journal.base = base;
  return { problem: '', touched: branches.map((_, at) => at).filter(at => was[at] !== is[at]), moved: branches.map((_, at) => at).filter(at => before[branches[at] ?? ''] !== now[branches[at] ?? '']), files: changedFiles(before[top] ?? '', now[top] ?? ''), top: before[top] ?? '' };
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
    const branches = Object.keys(undone.before ?? {});
    if (applied.undo) {
      const kept = keepUndone(`refs/ew/undone/${number}`, undone.before ?? {});
      if (kept.length) appendFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'undone.md'), `- The step ${undone.kind} ${undone.unit ?? undone.key ?? ''} was taken back; its work is kept in the run's repository: ${kept.join(', ')}\n`);
      cleanUp();
    }
    if (applied.undo && (applied.undo === 'all' || stackProblem(journal.base, branches, branches.at(-1) ?? ''))) restore(undone.before ?? {}, branches.at(-1) ?? '');
    return applied.undo && undone.kind === 'unit' ? [...applied.remarks, ...unitLeft(journal, undone, facts(journal, undone))] : applied.remarks;
  };
  switch (step.kind) {
    case 'check': {
      const { advice } = journal;
      const applied = applyChecks(journal, step, given<{ results: CheckResult[] }>('checked')?.results ?? []);
      // Before the code goes back: cut off after that, the same checks pass and nothing tells why.
      for (const { scope, text } of applied.remarks) addRemarks(scope, [text]);
      return act(applied, advice ?? step);
    }
    case 'consult':
      return act(applyDecision(journal, step, given<Decision>('decided')), step.stuck as Step);
    case 'validate': {
      const qa = given<{ ran: boolean; problem: string; reason: string }>('qa');
      // A round that did not run says nothing: the file then holds the results of an earlier one.
      const results = qa?.ran && existsSync(RESULTS_FILE()) ? (JSON.parse(readFileSync(RESULTS_FILE(), 'utf8')) as NonNullable<Validation['qa']>['results']) : [];
      return applyValidation(journal, step, { qa: qa && { problem: [qa.problem, qa.reason].filter(Boolean).join(': '), results }, requirements: given<NonNullable<Validation['requirements']>>('requirements') });
    }
    case 'replay':
      return applyReplay(journal, step, given<Replayed>('replayed') ?? { error: 'no answer', passed: [], failed: [] });
    case 'watch':
      return applyWatch(journal, given<Watched>('watched') ?? { red: [], comments: 0, unsure: [], remarks: ['Watching CI and the bots did not report.'] });
    // The pause stays the step under way until its answer reaches `pick`.
    case 'ask':
      return [];
    case 'wait-review':
    case 'finish':
      journal.step = null;
      return [];
    default:
      return act(applyAuthor(journal, step, given<AuthorResult>('author'), facts(journal, step)), step);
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
  // Comments count as seen once the watch that found them is recorded.
  if (existsSync(SEEN_NEXT())) renameSync(SEEN_NEXT(), SEEN());
}
emit({ finished: journal.stage === 'finished' });
