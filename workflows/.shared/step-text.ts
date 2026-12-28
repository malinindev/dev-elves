// What a step asks of its agent: the step's template (engineer-deliver/steps/<kind>.md) with its
// `{{names}}` filled in from the journal. The author's session goes on over the whole run, so each
// text says only what this step needs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { draftReasons, endsRun, LIMITS, openFindings, prOfScenario } from './flow.ts';
import { type Journal, keyOf, type Pr, type Step } from './journal.ts';
import { remarks } from './remarks.ts';
import { configDir, OPEN_FINDINGS, reviewTask, tasksDir } from './review.ts';

const steps = join(import.meta.dir, '..', 'engineer-deliver', 'steps');
/** How a comment is judged and answered: the same text /elf-pr goes by. */
const comments = () => readFileSync(join(import.meta.dir, 'comments.md'), 'utf8').trim();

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
  journal.prs.filter(pr => step.before?.[pr.branch]).map((pr, i) => `${i + 1}. \`${pr.branch}\` at \`${step.before?.[pr.branch]}\`: ${pr.name}${journal.lite ? '' : `, units ${pr.units.map(u => u.id).join(', ')}`}`).join('\n');

/** What the steps take from the run's settings: `before_review` runs once before a review, `after_fix` once after the review's fixes and once after a later fix, `advisory` once and blocks nothing. */
export type Settings = { title_language: string; task_key: string; stack: string; before_review: string; after_fix: string; advisory: string };
/** The project's checks as the author runs them: its shell has no `BASE_BRANCH`, which Archon gives to scripts alone. */
const checks = (text: string, instead = '') =>
  (text.includes('BASE_BRANCH') ? `\`BASE_BRANCH\` is not set in your shell: set it to \`${process.env.BASE_BRANCH ?? ''}\` for this.\n\n${text.trim()}` : text.trim() || instead);

/** What a pull request is reviewed against. */
const judgePlan = () => `the units above, as \`${artifact('doc.md')}\` plans them, its requirements and what
  it puts out of scope, and \`${artifact('qa', 'decisions.md')}\` when it exists. Give the reviewers copies.`;
const judgeLite = () => `the task word for word, \`${artifact('plan', 'approved-doc.md')}\`: the goal of every round is
  whether the change, with the pull requests below it, does all of it that is not out of scope here, and nothing it
  does not ask for. Beside it \`${artifact('doc.md')}\`, the same task with your plan and decisions: they explain a choice and never make the task smaller, but for a line
  \`(changed at implementation: …)\`, which was settled. Give the reviewers copies of both.`;

/** Into how many pull requests the author of a lite run splits its task, by the setting `stack`. */
const SPLIT: Record<string, string> = {
  auto: 'One pull request when the change fits in one. When it will exceed about 750 changed lines of code (tests, translations and lockfiles not counted), several of about 300, each green and reviewable on its own.',
  always: 'One pull request for each part that is green and reviewable on its own.',
  never: 'One pull request, however large the change is: the project wants it so.',
};
/** What the author of a lite run is given: the whole task, or the next pull request of its own plan. */
function partText(journal: Journal, at: number, doc: string): Record<string, string> {
  if (!at) return { heading: 'Do the task', part: `\`${doc}\` is the task as it was given, and all of it is yours. This step makes its first pull request, and the only one when the task fits in it.` };
  const later = journal.prs.slice(at + 1).map(pr => pr.name).join('; ');
  return {
    heading: `Do the next part of the task: ${journal.prs[at]?.name}`,
    part: `It is ${nameOf(journal, at)}, as the section \`## Plan\` of \`${doc}\` has it. The ones below are done and reviewed. ${later ? `Named as still to come after it: ${later}.` : 'You named none after it.'}`,
  };
}

/** The pull requests below this one that later work changed after their own review, each with the diff that shows it. */
function changedBelow(journal: Journal, at: number, step: Step): string {
  const lines = journal.prs.slice(0, at).flatMap(pr => {
    const now = step.before?.[pr.branch];
    return pr.reviewed && now && now !== pr.reviewed ? [`- ${pr.name}: \`git diff ${pr.reviewed} ${now}\``] : [];
  });
  return lines.length ? `Work on this pull request also changed the ones below it, after their own review. They are not reviewed again: name these changes in the scope too, so this review reads them.\n\n${lines.join('\n')}` : '';
}

/** The open remarks as they stand, numbered, for the author to say which no longer hold. */
export const remarkList = () => remarks().map((r, i) => `${i + 1}. (${r.scope}) ${r.text}`).join('\n') || 'None.';
/** The scenarios QA checked, for the author to say which a fix may have touched. */
const scenarioList = (journal: Journal) => journal.scenarios.map(s => `- ${keyOf(s)}: ${s.title}`).join('\n') || 'None: return an empty list.';

const branchList = (journal: Journal) => journal.prs.slice(0, journal.publish_count).map(pr => pr.branch).join(' ');
/** What QA rechecks after a fix is the author's word: it knows what it touched. */
const affected = (journal: Journal, common: Record<string, string>) => (journal.lite ? 'this run has no QA, so return an empty `affected`.' : fill('affected', common));
/** How a fix reaches the pull requests that are open already. */
const pushText = (journal: Journal, common: Record<string, string>) => fill('push', { ...common, branches: branchList(journal), refused: fill('refused', common) });
/** What the last pull request's author makes or finds for QA before its review: files the testers would not get. */
function made(journal: Journal, at: number): string {
  const file = artifact('qa', 'to-make.md');
  if (at < journal.prs.length - 1 || !existsSync(file)) return '';
  return `QA starts right after this step, and its scenarios need files the project does not have. Make each now with what the repository and this machine offer, under exactly this name in \`${artifact('qa', 'made')}\`, whatever folder a line below names, and open or read it to see that it is what is asked for. One you can neither find nor make as asked you leave out: QA goes on without it, and the report names it. They are never committed.\n\n${readFileSync(file, 'utf8').trim()}`;
}

function values(journal: Journal, step: Step, settings: Settings): Record<string, string> {
  const at = step.pr ?? journal.prs.length - 1;
  const common = {
    base: journal.base, base_branch: process.env.BASE_BRANCH ?? '', stack: stackLines(journal, step), pr: journal.prs[at] ? nameOf(journal, at) : '', branch: journal.prs[at]?.branch ?? '',
    after_fix: checks(settings.after_fix, 'the project\'s lint and types, for what you changed'), scenarios: scenarioList(journal),
  };
  switch (step.kind) {
    case 'unit': {
      const doc = artifact('doc.md');
      const pr = journal.prs[at] as Pr;
      const unit = pr.units.find(u => u.id === step.unit);
      const first = !pr.units.some(u => u.done);
      return { ...common, unit: step.unit ?? '', title: unit?.title ?? '', below: belowOf(journal, at), doc, ...partText(journal, at, doc), split: SPLIT[settings.stack] ?? SPLIT.auto ?? '', first: first ? `${journal.lite ? 'The' : 'It is the first unit of this pull request: the'} branch \`${pr.branch}\` was just made and checked out, on top of ${at ? 'the pull request below' : 'the base'}.` : '' };
    }
    case 'review': {
      const later = journal.prs.slice(at + 1).flatMap(pr => (journal.lite ? [`“${pr.name}”`] : pr.units.map(u => `${u.id} (${u.title})`))).join(', ');
      const below = belowOf(journal, at);
      return {
        ...common, below, units: journal.lite ? '' : `, units ${(journal.prs[at]?.units ?? []).map(u => `${u.id} (${u.title})`).join(', ')}`,
        judge_by: journal.lite ? judgeLite() : judgePlan(),
        before_review: checks(settings.before_review, 'the project\'s lint and types, for what this pull request changed'),
        advisory: settings.advisory.trim() ? `Then once, with \`PR_BASE\` set to the commit \`${step.before?.[below] || below}\`, the project's advisory checks, which block nothing:\n\n${checks(settings.advisory)}\n\nFix what they are right about; what is wrong, or what the ${journal.lite ? 'task' : 'plan'} needs as it is, you leave. Do not run them again.` : '',
        task: reviewTask(at), tasks_dir: tasksDir(), config_dir: configDir(), changed_below: changedBelow(journal, at, step),
        above: journal.prs.slice(at + 1).some(pr => step.before?.[pr.branch]) ? `The branches above it exist already: check out \`${common.branch}\` for the checks and the review, and the top branch again at the end.` : '',
        out_of_scope: later ? `Out of scope, to be written into every round: ${journal.lite ? `the pull requests still to come, as the section \`## Plan\` has them: ${later}` : `the units of the pull requests above this one, ${later}`}. Their absence here is no finding.` : '',
        made: made(journal, at),
      };
    }
    case 'fix-validation':
      return { ...common, affected: affected(journal, common), findings: findingsText(journal), round: journal.stage === 'publish' ? 'the only one while publishing' : `${journal.fix_rounds + 1} of ${LIMITS.fixRounds}`, push: journal.stage === 'publish' ? pushText(journal, common) : 'Do not push.' };
    case 'publish': {
      const held = draftReasons(journal);
      const prs = journal.prs.slice(0, journal.publish_count);
      return {
        ...common,
        prs: prs.map((pr, i) => `${i + 1}. \`${pr.branch}\` into \`${i ? prs[i - 1]?.branch : common.base_branch}\`${held.filter(d => d.at === i).map(d => `, as a draft (${d.why})`).join('')}${journal.lite && prs.length < 2 ? '' : `: “${pr.title}”`}`).join('\n'),
        title: journal.lite ? 'write one by the repository\'s rules, for what the change does' : 'the one in the list',
        branches: branchList(journal),
        remarks: remarkList(),
        affected: affected(journal, common),
        title_language: settings.title_language || `the one of the titles in the history of ${common.base_branch}`,
        key_rule: settings.task_key ? ` It carries the task key ${settings.task_key}, written the way that history writes keys.` : '',
        refused: fill('refused', common),
      };
    }
    case 'fix-delivery':
      return { ...common, watched: artifact('ship', 'watch.md'), comments: comments(), reply: join(import.meta.dir, 'reply.ts'), push: pushText(journal, common), affected: affected(journal, common), remarks: remarkList(), only: step.only_ci ? 'Only red CI is fixed from now on: leave the comments, they go to the report.' : '' };
    default:
      return common;
  }
}

/** What QA and the requirements check found, for the author and the independent reviewer. */
export function findingsText(journal: Journal): string {
  const { scenarios, looks, requirements } = openFindings(journal);
  return [
    ...scenarios.map(s => `- QA scenario ${keyOf(s)}, “${s.title}”, fails (${nameOf(journal, prOfScenario(journal, s))}, units ${s.units.join(', ') || 'not said'}). Seen: ${s.observed}`),
    ...looks.map(l => `- ${l.id}, a window looks wrong in QA scenario ${l.scenario}: ${l.text}`),
    ...requirements.map(r => `- Requirement ${r.id} is not met: ${r.evidence}`),
  ].join('\n');
}

/** The text of an author's step. */
export function stepText(journal: Journal, step: Step, interrupted: boolean, settings: Settings): string {
  const top = Object.keys(step.before ?? {}).at(-1);
  const notes = [
    journal.new_author ? `Your session is new: an earlier one wrote what is there, and you go on with its work. Before this step read the ${journal.lite ? 'task' : 'plan'} (\`${artifact('doc.md')}\`)${existsSync(artifact('deviations.md')) ? `, what changed in it since (\`${artifact('deviations.md')}\`)` : ''}${existsSync(artifact('undone.md')) ? `, the work that was set aside and may still be of use (\`${artifact('undone.md')}\`)` : ''}${top ? `, and see what is made so far (\`git log --reverse --stat ${journal.base}..${top}\`); of the code, read what this step builds on` : ''}. What is done stays: do not do it again.` : '',
    interrupted ? 'This step was cut off before it reported. See what is done already (`git status`, `git log`, open pull requests), finish or abort a half-done rebase, and go on from there.' : '',
    step.kind === 'unit' && existsSync(OPEN_FINDINGS()) ? `The last review of the plan left serious findings, and the plan was not changed for them: \`${OPEN_FINDINGS()}\`. Check in the code each one that touches this unit; one that no unit covers belongs to the unit whose code is closest to it, or to the last one. When it holds, build the unit right, whatever the plan says; when it asks for more than the task, leave it. One whose title starts with \`Cut:\` says the plan is larger than the task: build the unit as planned all the same, for its requirements and QA scenarios are settled.` : '',
    step.decision ? `An independent reviewer decided: ${step.decision}` : '',
    step.note,
  ].filter(Boolean).join('\n\n');
  return [fill(journal.lite && step.kind === 'unit' ? 'task' : step.kind, values(journal, step, settings)), notes && `## Before you start\n\n${notes}`].filter(Boolean).join('\n\n');
}

/** What the independent reviewer decides on: the stuck step as the author got it, and why it is stuck. */
export function situation(journal: Journal, step: Step, settings: Settings): string {
  const stuck = step.stuck as Step;
  const all = endsRun(journal, stuck) ? '\n\nNothing of the task is done before this step: when you decide `stop`, the run ends with nothing published, whatever is said of `stop` below, and `guidance` is the reason a person reads in the report. Choose it for what only a person can decide. The size of the task is no reason.'
    : journal.lite && stuck.kind === 'unit' ? '\n\nThe pull requests below this one are done and reviewed: when you decide `stop`, they are published without this part of the task and those after it.' : '';
  return `${step.note}${all}\n\nThe author's step, as it was given:\n\n${stepText({ ...journal, new_author: false }, { ...stuck, note: '', decision: '' }, false, settings)}`;
}
