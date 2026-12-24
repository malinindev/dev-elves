// What a step asks of its agent: the step's template (engineer-deliver/steps/<kind>.md) with its
// `{{names}}` filled in from the journal. The author's session goes on over the whole run, so each
// text says only what this step needs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftReasons, LIMITS, openFindings, prOfLoop, prOfScenario } from './flow.ts';
import { type Journal, keyOf, type Pr, type Step } from './journal.ts';
import { OPEN_FINDINGS } from './plan-loop.ts';

const steps = join(import.meta.dir, '..', 'engineer-deliver', 'steps');

/** A template with every `{{name}}` filled in; a name without a value is a mistake, not a blank. */
export function fill(name: string, values: Record<string, string>): string {
  return readFileSync(join(steps, `${name}.md`), 'utf8').replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`steps/${name}.md names {{${key}}}, which the step does not give`);
    return value;
  }).trim();
}

const artifact = (...path: string[]) => join(process.env.ARTIFACTS_DIR ?? '', ...path);
const nameOf = (journal: Journal, at: number) => `pull request ${at + 1} of ${journal.prs.length}, ${journal.prs[at]?.name} (branch \`${journal.prs[at]?.branch}\`)`;
/** The commit or branch a pull request starts from. */
const belowOf = (journal: Journal, at: number) => (at > 0 ? (journal.prs[at - 1] as Pr).branch : journal.base);
/** Every branch that exists, bottom first, for an author that must fix a lower one. */
const stackLines = (journal: Journal, step: Step) =>
  journal.prs.filter(pr => step.before?.[pr.branch]).map((pr, i) => `${i + 1}. \`${pr.branch}\` at \`${step.before?.[pr.branch]}\`: ${pr.name}, units ${pr.units.map(u => u.id).join(', ')}`).join('\n');

/** What a loop reviews, in words. */
function reviewed(journal: Journal, key: string): string {
  const at = prOfLoop(key);
  return at === undefined ? `the fixes of round ${key.split('-')[1]} after QA and the requirements check` : nameOf(journal, at);
}

/** What the steps take from the run's settings. */
export type Settings = { title_language: string; task_key: string };

function values(journal: Journal, step: Step, settings: Settings): Record<string, string> {
  const at = step.pr ?? journal.prs.length - 1;
  const common = { base: journal.base, base_branch: process.env.BASE_BRANCH ?? '', stack: stackLines(journal, step), log: step.log ?? '', pr: journal.prs[at] ? nameOf(journal, at) : '', branch: journal.prs[at]?.branch ?? '' };
  switch (step.kind) {
    case 'unit': {
      const pr = journal.prs[at] as Pr;
      const unit = pr.units.find(u => u.id === step.unit);
      const first = !pr.units.some(u => u.done);
      return { ...common, unit: step.unit ?? '', title: unit?.title ?? '', below: belowOf(journal, at), first: first ? `It is the first unit of this pull request: the branch \`${pr.branch}\` was just made and checked out, on top of ${at ? 'the pull request below' : 'the base'}.` : '' };
    }
    case 'fix-review': {
      const loop = journal.loops[step.key ?? ''];
      return { ...common, subject: reviewed(journal, step.key ?? ''), report: loop?.report ?? '', list: loop?.list ?? '', previous: loop?.previous || 'none, this is the first round', round: String(loop?.round ?? 0) };
    }
    case 'fix-validation':
      return { ...common, findings: findingsText(journal), round: journal.stage === 'publish' ? 'the only one while publishing' : `${journal.fix_rounds + 1} of ${LIMITS.fixRounds}` };
    case 'publish': {
      const held = draftReasons(journal);
      const prs = journal.prs.slice(0, journal.publish_count);
      return {
        ...common,
        prs: prs.map((pr, i) => `${i + 1}. \`${pr.branch}\` into \`${i ? prs[i - 1]?.branch : common.base_branch}\`${held.filter(d => d.at === i).map(d => `, as a draft (${d.why})`).join('')}: “${pr.title}”`).join('\n'),
        branches: prs.map(pr => pr.branch).join(' '),
        title_language: settings.title_language || `the one of the titles in the history of ${common.base_branch}`,
        key_rule: settings.task_key ? ` It carries the task key ${settings.task_key}, written the way that history writes keys.` : '',
        refused: fill('refused', common),
      };
    }
    case 'fix-delivery':
      return { ...common, watched: artifact('ship', 'watch.md'), only: step.only_ci ? 'Only red CI is fixed from now on: leave the comments, they go to the report.' : '' };
    default:
      return common;
  }
}

/** What QA and the requirements check found, for the author and the independent reviewer. */
export function findingsText(journal: Journal): string {
  const { scenarios, requirements } = openFindings(journal);
  return [
    ...scenarios.map(s => `- QA scenario ${keyOf(s)}, “${s.title}”, fails (${nameOf(journal, prOfScenario(journal, s))}, units ${s.units.join(', ') || 'not said'}). Seen: ${s.observed}${s.test ? ` Its recorded test: \`${artifact('qa', s.test)}\`.` : ''}`),
    ...requirements.map(r => `- Requirement ${r.id} is not met: ${r.evidence}`),
  ].join('\n');
}

/** The text of an author's step. */
export function stepText(journal: Journal, step: Step, interrupted: boolean, settings: Settings): string {
  const top = Object.keys(step.before ?? {}).at(-1);
  const notes = [
    journal.new_author ? `Your session is new: an earlier one wrote what is there, and you go on with its work. Before this step read the plan (\`${artifact('doc.md')}\`)${existsSync(artifact('deviations.md')) ? `, what changed in it since (\`${artifact('deviations.md')}\`)` : ''}${existsSync(artifact('undone.md')) ? `, the work that was set aside and may still be of use (\`${artifact('undone.md')}\`)` : ''}${top ? `, and see what is made so far (\`git log --reverse --stat ${journal.base}..${top}\`); of the code, read what this step builds on` : ''}. What is done stays: do not do it again.` : '',
    interrupted ? 'This step was cut off before it reported. See what is done already (`git status`, `git log`, open pull requests), finish or abort a half-done rebase, and go on from there.' : '',
    step.kind === 'unit' && existsSync(OPEN_FINDINGS()) ? `The last review of the plan left serious findings, and the plan was not changed for them: \`${OPEN_FINDINGS()}\`. Check in the code each one that touches this unit; one that no unit covers belongs to the unit whose code is closest to it, or to the last one. When it holds, build the unit right, whatever the plan says; when it asks for more than the task, leave it.` : '',
    step.decision ? `An independent reviewer decided: ${step.decision}` : '',
    step.note,
  ].filter(Boolean).join('\n\n');
  return [fill(step.kind === 'publish' && journal.pushes ? 'publish-again' : step.kind, values(journal, step, settings)), notes && `## Before you start\n\n${notes}`].filter(Boolean).join('\n\n');
}

/** What the independent reviewer decides on: the stuck step as the author got it, and why it is stuck. */
export function situation(journal: Journal, step: Step, settings: Settings): string {
  const stuck = step.stuck as Step;
  return `${step.note}\n\nThe author's step, as it was given:\n\n${stepText({ ...journal, new_author: false }, { ...stuck, note: '', decision: '' }, false, settings)}`;
}

/** What a review round reads: the diff by commits, so it stays the same while branches move. */
export function reviewRequest(journal: Journal, key: string, commitOf: (ref: string) => string): { commit: string; scope: string; goal: string } {
  const loop = journal.loops[key];
  const at = prOfLoop(key);
  const top = journal.prs.map(pr => commitOf(`refs/heads/${pr.branch}`)).filter(Boolean).at(-1) ?? '';
  const commit = at === undefined ? top : commitOf(`refs/heads/${journal.prs[at]?.branch}`);
  const from = at === undefined ? (loop?.since ?? '') : commitOf(at ? `refs/heads/${journal.prs[at - 1]?.branch}` : journal.base);
  const units = (prs: Pr[]) => prs.flatMap(pr => pr.units.map(u => `${u.id} (${u.title})`)).join(', ');
  const later = at === undefined ? [] : journal.prs.slice(at + 1);
  const decisions = existsSync(artifact('qa', 'decisions.md')) ? ' How contradictions of the specification were settled, which binds you: context/decisions.md.' : '';
  return {
    commit,
    scope: `Review the changes of ${reviewed(journal, key)}, with the fixes made in this loop. Diff command: git diff ${from} ${commit}`,
    goal: [
      at === undefined
        ? 'These commits fix what QA and the requirements check found in a reviewed change. Judge whether each fix removes the cause and breaks nothing around it.'
        : `Units ${units([journal.prs[at] as Pr])} of the plan in context/doc.md, built to their requirements and the plan's verification contract.`,
      `Judge it also by the repository rules its AGENTS.md files and rule documents set for the files it touches, and by its tests: each requirement has a test that would fail without it, and no test was weakened.${decisions}`,
      later.length ? `Out of scope, written down for every round: the units of the pull requests above this one, ${units(later)}. Their absence here is no finding.` : '',
    ].filter(Boolean).join(' '),
  };
}
