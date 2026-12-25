// What the run does next, and what a finished step changes: the whole order of building, checking
// and publishing, with every limit in one place. It reads and writes the journal only: commands,
// git and GitHub are the work of its callers (engineer-deliver's pick and record).
import { type Journal, keyOf, type Look, type Pr, type Red, type Requirement, type Scenario, type Step, type Todo } from './journal.ts';
import { unitAt } from './lite.ts';
import { WHOLE } from './remarks.ts';

export const LIMITS = {
  /** Tries of an author's step that left the stack unusable, before an independent decision. */
  attempts: 3,
  /** Review rounds that failed or lost a reviewer, one after another: then the run goes on without the review. */
  reviewFailures: 2,
  /** Rounds of fixes after QA and the requirements check. */
  fixRounds: 3,
  /** Pushes that answer CI and the bots, then pushes for red CI alone. */
  pushes: 3,
  ciPushes: 3,
  /** Reruns of CI for a flaky test. */
  reruns: 2,
  /** After this the run asks a person whether to go on. */
  hours: 48,
} as const;

export type Leave = { scope: string; text: string };
/** What the caller does besides writing the journal: leave remarks, amend the plan, undo a step. */
export type Applied = { remarks: Leave[]; undo?: 'uncommitted' | 'all'; /** Why a review was cut short. */ why?: string; amend?: string };
/** What an author that gave no answer said. */
const NO_ANSWER: AuthorResult = { status: 'failed', summary: '', sign_in: '', fixed: [], affected: [], unconfirmed: [], older: [], not_ours: [], rerun: false, settled: [], remarks: [] };
/** What the caller saw in the checkout after an author's step. */
export type Facts = {
  /** Why the next step cannot stand on the stack as it is, or ''. */
  problem: string;
  /** Whether any branch points at another commit, also when only a message changed. */
  moved: boolean;
  /** The files that differ from before the step. */
  files: string[];
  /** The commit each branch points at now, by its place. */
  tips: string[];
  /** After `review`: what revmux's own files say of it. */
  review?: ReviewEnd;
  /** After a unit of a lite run: the name of its pull request, and those its author still sees to come, bottom first. */
  parts?: { name: string; later: { name: string; branch: string }[] };
};
/**
 * `problem`: why its last round is no verdict, or ''; `failures`: such rounds at its end, one after
 * another. `findings`: those of its last complete round and of the ones that failed after it, each
 * `<round>/<ID>`: every round counts its findings anew.
 */
export type ReviewEnd = { rounds: number; problem: string; failures: number; findings: { id: string; gating: boolean; line: string }[] };

export type AuthorResult = {
  status: 'done' | 'stuck' | 'failed';
  summary: string;
  /** What a person has to sign in to again before the step can go on, or ''. */
  sign_in: string;
  /** review: findings fixed after their round, `<round>/<ID>`. */
  fixed: string[];
  /** After QA has run: the scenarios a change may have touched, by ID. */
  affected: string[];
  /** fix-validation: what the author could not reproduce, with the evidence. */
  unconfirmed: { id: string; why: string }[];
  /** fix-validation: what was wrong with a window before this change. */
  older: { id: string; why: string }[];
  /** fix-delivery: checks that fail the same way on the base branch, and whether to run CI again. */
  not_ours: { name: string; pr: number }[];
  rerun: boolean;
  /** publish, fix-delivery: open remarks that no longer hold, by their numbers in the step. */
  settled: number[];
  /** Anything a person should know, each its own line. */
  remarks: string[];
  /** The unit of a lite run: what its pull request does, and the pull requests still to come, in a few words each. */
  name?: string;
  later?: string[];
};
export type Decision = { decision: 'continue' | 'stop'; guidance: string; spec_amendment: string };
export type Validation = {
  /** `sign_in`: why the test accounts could not sign in, or ''. `looks`: what was wrong with the windows on the way. */
  qa: { problem: string; sign_in: string; results: { id: string; device: string; status: 'pass' | 'fail' | 'blocked'; observed: string; looks: string[] }[] } | null;
  requirements: { items: { id: string; status: 'met' | 'not-met' | 'unclear'; evidence: string }[]; unrequested: string[]; deviations: string[] } | null;
};
/** `unsure`: what could not be learnt of CI, true until the next watch; `remarks` stay; `sign_in`: GitHub no longer takes the login. */
export type Watched = { red: Red[]; comments: number; unsure: string[]; remarks: string[]; sign_in: string };

/** The findings nobody fixed. A bare ID names one only when no other round has the same. */
export const unanswered = <T extends { id: string }>(findings: T[], fixed: string[]): T[] => {
  const bare = (id: string) => id.slice(id.indexOf('/') + 1);
  const alone = (id: string) => findings.filter(f => bare(f.id) === bare(id)).length === 1;
  return findings.filter(({ id }) => !fixed.includes(id) && !(fixed.includes(bare(id)) && alone(id)));
};

const step = (kind: Step['kind'], fields: Partial<Step> = {}): Step => ({ kind, attempt: 1, consulted: false, note: '', ...fields });
const scopeOf = (journal: Journal, pr?: number) => (pr === undefined || journal.prs.length < 2 ? WHOLE : (journal.prs[pr]?.name ?? WHOLE));
const whole = (text: string): Leave => ({ scope: WHOLE, text });

// ---------------------------------------------------------------- what the journal says

/** The pull request a scenario belongs to: the highest that holds one of its units, else the top one. */
export function prOfScenario(journal: Journal, scenario: Scenario): number {
  const at = journal.prs.findLastIndex(pr => pr.units.some(u => scenario.units.includes(u.id)));
  return at < 0 ? journal.prs.length - 1 : at;
}
/** The scenarios these IDs name (`S1`, or `S1@mobile`), as their keys. */
const keysOf = (journal: Journal, ids: string[]) => journal.scenarios.filter(s => ids.includes(s.id) || ids.includes(keyOf(s))).map(keyOf);
/** What a round of fixes is for: failing scenarios, windows that look wrong, and requirements shown not met. */
export const openFindings = (journal: Journal) => ({
  scenarios: journal.scenarios.filter(s => s.status === 'fail'),
  looks: journal.looks.filter(l => l.status === 'open'),
  requirements: Object.entries(journal.requirements).filter(([, r]) => r.status === 'not-met').map(([id, r]) => ({ id, evidence: r.evidence })),
});
const anyFinding = (journal: Journal) => Object.values(openFindings(journal)).some(found => found.length > 0);
/**
 * The pull requests that stay drafts, each with why: a scenario that fails, or whose failure nobody
 * could check again, a unit left undone, a requirement (on the top one, which has all the code), and
 * at the end of the run red CI, unless the author has just seen it red on the base branch too.
 */
export function draftReasons(journal: Journal, atTheEnd = false): { at: number; why: string }[] {
  const { requirements } = openFindings(journal);
  const held: Partial<Record<Scenario['status'], string>> = { fail: 'does not work', unproven: 'failed, and nobody could check it again' };
  return journal.prs.slice(0, journal.publish_count).flatMap((pr, at) => {
    const why = [
      ...journal.scenarios.filter(s => prOfScenario(journal, s) === at).flatMap(s => (held[s.status] ? [`QA scenario ${s.id} (${s.device}) ${held[s.status]}`] : [])),
      ...(at === journal.publish_count - 1 ? requirements.map(r => `requirement ${r.id} is not met`) : []),
      ...pr.units.filter(u => u.left).map(u => `unit ${u.id} was not finished`),
      ...(atTheEnd ? journal.red.filter(r => r.at === at).map(r => `CI is red: ${r.name}`) : []),
    ];
    return why.length ? [{ at, why: why.join('; ') }] : [];
  });
}
export const drafts = (journal: Journal, atTheEnd = false): number[] => draftReasons(journal, atTheEnd).map(d => d.at);

// ---------------------------------------------------------------- the next step

/** The next step; moves the journal to its next stage when one is over. */
export function nextStep(journal: Journal, now: number): Step {
  if (journal.stage !== 'finished' && journal.step) return journal.step;
  if (journal.stage !== 'finished' && now >= journal.deadline && !journal.stopped) return step('ask');
  if (journal.stage === 'build') {
    const found = buildStep(journal);
    if (found) return found;
    journal.stage = 'validate';
    journal.todo = journal.lite ? [] : [{ kind: 'validate', scenarios: null, requirements: null }];
  }
  while (journal.stage !== 'finished') {
    const [todo] = journal.todo;
    const found = todo && todoStep(journal, todo);
    if (found) return found;
    if (todo) journal.todo.shift();
    else if (journal.stage === 'publish') finish(journal, 'published');
    else {
      journal.stage = 'publish';
      journal.todo.push({ kind: 'publish' });
    }
  }
  return step('finish');
}

/** One pull request at a time, from the bottom: its units, then its review. */
function buildStep(journal: Journal): Step | null {
  const at = journal.prs.findIndex(pr => pr.status !== 'done');
  const unit = journal.prs[at]?.units.find(u => !u.done);
  if (unit) return step('unit', { pr: at, unit: unit.id });
  return at < 0 ? null : step('review', { pr: at });
}

/** The step of a piece of work, or null when nothing is left of it. */
function todoStep(journal: Journal, todo: Todo): Step | null {
  switch (todo.kind) {
    case 'validate': {
      const scenarios = todo.scenarios ?? journal.scenarios.map(keyOf);
      return scenarios.length || todo.requirements === null || todo.requirements.length ? step('validate', { scenarios, requirements: todo.requirements }) : null;
    }
    case 'fix-validation':
      return anyFinding(journal) ? step('fix-validation') : null;
    case 'fix-delivery':
      return step('fix-delivery', { only_ci: todo.only_ci });
    case 'publish':
      return step('publish');
    case 'watch':
      return step('watch');
  }
}

export function finish(journal: Journal, outcome: Journal['outcome'], reason = '') {
  Object.assign(journal, { stage: 'finished', step: null, todo: [], outcome, reason });
}

/** The step that waited for a sign-in, to go on with once a person has renewed it. What a decision is asked about is its note, and stays as it is. */
const signedIn = (stuck: Step, note: string): Step =>
  stuck.kind === 'consult' ? { ...stuck, attempt: 1 } : { ...stuck, attempt: 1, note: [stuck.note, `This step stopped for a sign-in (${note}), which a person has renewed. Go on from what is done already.`].filter(Boolean).join('\n\n') };

/**
 * A person's answer to a pause. `goOn` works on: for as long again after the time ran out, or with
 * the same step once more after a sign-in; otherwise what is ready is published.
 */
export function answer(journal: Journal, goOn: boolean, now: number): Leave[] {
  const { stuck, note = '' } = journal.step ?? {};
  journal.step = null;
  if (goOn) {
    if (stuck) journal.step = signedIn(stuck, note);
    else journal.deadline = now + LIMITS.hours * 3_600_000;
    journal.mcp_down = [];
    return [];
  }
  journal.stopped = true;
  if (journal.pushes > 0) {
    finish(journal, 'published');
    // What GitHub has may be older than what the journal knows of the code.
    if (stuck) journal.open = 0;
    return [whole('A person stopped the run while it answered CI and the review bots: what it had not pushed by then is only on its local branches.')];
  }
  if (stuck?.kind === 'publish') {
    finish(journal, 'not-published', `A person stopped the run, which could not publish: ${note}`);
    return [];
  }
  const checked = journal.stage === 'publish';
  const ready = journal.prs.findIndex(pr => pr.status !== 'done');
  journal.publish_count = ready < 0 ? journal.prs.length : ready;
  if (!journal.publish_count) {
    finish(journal, 'stopped', 'A person stopped the run before a pull request was ready.');
    return [];
  }
  journal.stage = 'publish';
  journal.todo = [{ kind: 'publish' }];
  const left = journal.prs.slice(journal.publish_count).map(pr => pr.name);
  return [
    ...(left.length ? [whole(`A person stopped the run before these pull requests were ready, so they are not published: ${left.join(', ')}.`)] : []),
    ...(checked || journal.lite ? [] : [whole('A person stopped the run before QA, the requirements check and their fixes were over.')]),
  ];
}

/**
 * A run that goes on from this journal (take-over.ts): its author has a session of its own and
 * knows nothing of the work yet, and the 48 hours count anew. What ended the earlier run without
 * its pull requests published, a push that did not go through, a person's word or a
 * lite task that was not finished, is tried again.
 */
export function goOn(journal: Journal, now: number) {
  journal.new_author = true;
  journal.deadline = now + LIMITS.hours * 3_600_000;
  if (journal.step?.kind === 'ask') journal.step = journal.step.stuck ? signedIn(journal.step.stuck, journal.step.note) : null;
  if (journal.step?.kind === 'finish') journal.step = null;
  if (journal.outcome === 'not-published') Object.assign(journal, { stage: 'publish', todo: [{ kind: 'publish' }], outcome: '', reason: '' });
  if (journal.outcome === 'stopped' || journal.outcome === 'failed') Object.assign(journal, { stage: 'build', stopped: false, publish_count: journal.prs.length, outcome: '', reason: '' });
}

// ---------------------------------------------------------------- the author

/** Applies an author's step. One whose work nothing can stand on is tried again, then gets a decision. */
export function applyAuthor(journal: Journal, current: Step, result: AuthorResult | null, facts: Facts): Applied {
  // The session that answered has read what the change is.
  if (result) journal.new_author = false;
  if (result?.sign_in.trim()) {
    journal.step = step('ask', { stuck: current, note: result.sign_in.trim() });
    return { remarks: [] };
  }
  // Rounds that failed twice in a row end the review, whatever the author calls that.
  const over = current.kind === 'review' && !facts.problem && (facts.review?.failures ?? 0) >= LIMITS.reviewFailures;
  const status = over && result ? 'done' : result?.status;
  const problem = !result ? 'The step ended without an answer.' : status === 'failed' ? result.summary || 'The step failed.' : status === 'done' ? facts.problem || unreviewed(current, facts) : '';
  if (problem && current.attempt < LIMITS.attempts) {
    journal.step = { ...current, attempt: current.attempt + 1, note: `The attempt before did not hold: ${problem}` };
    return { remarks: [] };
  }
  const why = problem || (status === 'stuck' ? result?.summary || 'The step is stuck.' : '');
  const landed = why !== '' && onGitHub(journal, current, facts);
  if (why && !landed) {
    if (current.consulted) return giveUp(journal, current, why);
    // Nobody decides on a review that does not run: the code goes on without it.
    if (current.kind === 'review') {
      journal.step = null;
      return { remarks: reviewEnded(journal, current, result?.fixed ?? [], facts, why).map(text => ({ scope: scopeOf(journal, current.pr), text })), undo: 'uncommitted', why };
    }
    journal.step = step('consult', { stuck: current, note: why });
    return { remarks: [] };
  }
  journal.step = null;
  const scope = scopeOf(journal, current.pr);
  // Nobody said what a step that ended without an answer may have touched.
  const { remarks, ...answer } = result ?? { ...NO_ANSWER, affected: journal.scenarios.map(keyOf) };
  // They count as seen by now, so no later watch brings them again.
  const comments = current.kind === 'fix-delivery' && !current.only_ci && journal.comments_left ? ` Of ${journal.comments_left} review comments some may have no answer.` : '';
  const said = [...(landed ? [`The author's last step was pushed, but it stopped before its end: ${why}${comments}`] : []), ...remarks].map(text => ({ scope, text }));
  switch (current.kind) {
    case 'unit':
      if (journal.lite) {
        const nothing = partDone(journal, current, answer.summary, facts);
        // The names, and whether there are several pull requests, are known only now.
        return { remarks: [...remarks.map(text => ({ scope: nothing ? WHOLE : scopeOf(journal, current.pr), text })), ...(nothing && journal.outcome !== 'failed' ? [whole(nothing)] : [])] };
      }
      unitDone(journal, current);
      return { remarks: [...said, ...(facts.files.length ? [] : [{ scope, text: `Unit ${current.unit} changed nothing: ${answer.summary}` }])] };
    case 'review':
      return { remarks: [...said, ...reviewEnded(journal, current, answer.fixed, facts).map(text => ({ scope, text }))] };
    case 'fix-validation':
      validationFixed(journal, answer, facts);
      return { remarks: said };
    case 'publish':
      // What a hook refused was fixed on the way.
      pushed(journal, facts.files.length ? keysOf(journal, answer.affected) : [], []);
      if (journal.stopped) journal.todo = [];
      return { remarks: said };
    case 'fix-delivery':
      deliveryFixed(journal, current, answer, facts);
      return { remarks: said };
    default:
      throw new Error(`${current.kind} is not an author's step`);
  }
}

type Answer = Omit<AuthorResult, 'remarks'>;

/** Whether the step's work is on GitHub, whole, whatever its author says: then QA and CI look at it, and it is not taken back. */
const onGitHub = (journal: Journal, current: Step, facts: Facts) =>
  journal.stage === 'publish' && !facts.problem && (current.kind === 'publish' || (['fix-delivery', 'fix-validation'].includes(current.kind) && facts.moved));

/** The branches went to GitHub: QA looks again at what the fix may have touched while CI runs. */
function pushed(journal: Journal, scenarios: string[], requirements: string[]) {
  journal.pushes += 1;
  Object.assign(journal, { red: [], not_ours: [], ci_unsure: [] });
  journal.todo = [...(scenarios.length || requirements.length ? [{ kind: 'validate' as const, scenarios, requirements }] : []), { kind: 'watch' }];
}

function unitDone(journal: Journal, current: Step) {
  const pr = journal.prs[current.pr ?? 0] as Pr;
  for (const unit of pr.units.filter(u => u.id === current.unit)) unit.done = true;
  if (pr.units.every(u => u.done)) pr.status = 'review';
}

/**
 * A lite run has no plan to split its task: after each pull request its author says which are still to
 * come, and they replace those it named before. One in which nothing was changed is dropped; returns
 * that, or ''.
 */
function partDone(journal: Journal, current: Step, summary: string, { tips, parts }: Facts): string {
  const at = current.pr ?? 0;
  const own = journal.prs[at] as Pr;
  const empty = tips[at] === (at ? tips[at - 1] : journal.base);
  if (!empty) {
    unitDone(journal, current);
    if (parts?.name) Object.assign(own, { name: parts.name, title: parts.name });
  }
  const made = journal.prs.slice(0, empty ? at : at + 1);
  const later = (parts?.later ?? []).map(({ name, branch }, i): Pr => ({
    name, title: name, branch, units: [{ id: unitAt(made.length + i), title: name, done: false, left: false }], status: 'building', reviewed: '', review: '',
  }));
  journal.prs = [...made, ...later];
  if (journal.prs.length) {
    journal.publish_count = journal.prs.length;
    if (empty && !later.length) reviewAgain(journal, tips);
  } else {
    journal.prs = [own];
    finish(journal, 'failed', `Nothing was changed, so there is no pull request. The author says: ${summary}`);
  }
  return empty ? `“${own.name}” has no pull request of its own: ${summary}` : '';
}

/** The last part has no pull request whose review would read what it changed in those below: the top one is reviewed again for that. */
function reviewAgain(journal: Journal, tips: (string | undefined)[]) {
  const top = journal.prs.at(-1);
  if (top && journal.prs.some((pr, i) => pr.reviewed && tips[i] && tips[i] !== pr.reviewed)) top.status = 'review';
}

/** Why a review step that says it is done is not: no round to speak of, though another could still give one. */
const unreviewed = (current: Step, { review }: Facts) =>
  current.kind === 'review' && review?.problem && review.failures < LIMITS.reviewFailures ? `The review has no complete last round: ${review.problem}` : '';

/**
 * Ends the review of a pull request; returns what it leaves open, after `cutShort`, why its author
 * could not take it to its end. The ones below, changed or not, are not reviewed again.
 */
function reviewEnded(journal: Journal, current: Step, fixed: string[], { review, tips }: Facts, cutShort = ''): string[] {
  const at = current.pr ?? 0;
  journal.prs.slice(0, at + 1).forEach((pr, i) => { pr.reviewed = tips[i] ?? pr.reviewed; });
  const pr = journal.prs[at] as Pr;
  pr.status = 'done';
  const open = unanswered(review?.findings ?? [], fixed);
  // Rounds that failed may each have found the same.
  const lines = [...new Set(open.map(f => f.line))];
  const rounds = `${review?.rounds ?? 0} ${review?.rounds === 1 ? 'round' : 'rounds'}`;
  if (!review || review.problem) {
    pr.review = `did not complete after ${rounds}`;
    return [`The code review (revmux) did not complete, so this code went on without a clean review: ${[review?.problem || 'it left no report', cutShort].filter(Boolean).join('. ')}`, ...lines];
  }
  const gating = open.filter(f => f.gating).length;
  pr.review = gating ? `stopped after ${rounds} with ${gating} serious ${gating === 1 ? 'finding' : 'findings'} open` : cutShort ? `stopped after ${rounds}` : `clean after ${rounds}`;
  return [...(cutShort ? [`The code review (revmux) was stopped before its end: ${cutShort}`] : []), ...lines];
}

/**
 * What a review that was cut short had fixed is not on its branches, or not all of it: no finding
 * of `facts` counts as fixed. Returns what to leave open instead of what the review left.
 */
export const reviewReopened = (journal: Journal, current: Step, facts: Facts, why: string): Leave[] =>
  reviewEnded(journal, current, [], facts, why).map(text => ({ scope: scopeOf(journal, current.pr), text }));

/** The last round of fixes starts with an independent look at what survived the ones before. */
export const needsLook = (journal: Journal, current: Step) =>
  current.kind === 'fix-validation' && journal.stage === 'validate' && journal.fix_rounds === LIMITS.fixRounds - 1 && !current.consulted;
export const lookFirst = (current: Step): Step =>
  step('consult', { stuck: current, note: `These findings survived ${LIMITS.fixRounds - 1} rounds of fixes, and one round is left. Find the real cause of each and say what to change.` });

function validationFixed(journal: Journal, result: Answer, facts: Facts) {
  journal.todo.shift();
  if (journal.stage === 'publish') journal.delivery_bug_fixed = true;
  else journal.fix_rounds += 1;
  const looks = openFindings(journal).looks;
  for (const { id, why } of result.unconfirmed) {
    for (const s of openFindings(journal).scenarios.filter(s => s.id === id || keyOf(s) === id)) Object.assign(s, { status: 'unconfirmed', observed: `${s.observed} The author could not reproduce it: ${why}` });
    for (const look of looks.filter(l => l.id === id)) Object.assign(look, { status: 'left', why } satisfies Partial<Look>);
    const requirement = journal.requirements[id];
    if (requirement?.status === 'not-met') Object.assign(requirement, { status: 'unconfirmed', evidence: `${requirement.evidence} The author's evidence against it: ${why}` });
  }
  for (const { id, why } of result.older) for (const look of looks.filter(l => l.id === id)) Object.assign(look, { status: 'older', why } satisfies Partial<Look>);
  if (!facts.files.length) return;
  const { scenarios, requirements } = openFindings(journal);
  const fixed = looks.filter(l => l.status === 'open');
  for (const look of fixed) look.status = 'changed';
  const again = keysOf(journal, [...result.affected, ...scenarios.map(keyOf), ...fixed.map(l => l.scenario)]);
  const ids = requirements.map(r => r.id);
  if (journal.stage === 'validate') return void journal.todo.unshift({ kind: 'validate', scenarios: again, requirements: ids });
  if (journal.pushes >= LIMITS.pushes) journal.unreviewed.push(result.summary);
  pushed(journal, again, ids);
}

function deliveryFixed(journal: Journal, current: Step, result: Answer, facts: Facts) {
  const baseline = (r: Red) => result.not_ours.some(each => each.name === r.name && each.pr === r.pr);
  journal.not_ours.push(...journal.red.filter(baseline));
  journal.known_red = [...new Set([...journal.known_red, ...journal.not_ours.map(r => r.name)])];
  journal.red = journal.red.filter(r => !baseline(r));
  if (!current.only_ci) journal.comments_left = 0;
  journal.todo = [];
  if (facts.moved) {
    if (journal.pushes >= LIMITS.pushes) journal.unreviewed.push(result.summary);
    pushed(journal, facts.files.length ? keysOf(journal, result.affected) : [], []);
  } else if (result.rerun && journal.reruns < LIMITS.reruns) {
    journal.reruns += 1;
    journal.todo = [{ kind: 'watch' }];
  }
}

/** Whether the run is over without this step: before the first pull request of a lite run there is nothing to publish. */
export const endsRun = (journal: Journal, current: Step) => journal.lite && current.kind === 'unit' && !current.pr;

export function applyDecision(journal: Journal, current: Step, decision: Decision | null): Applied {
  const stuck = current.stuck as Step;
  if (decision?.decision !== 'continue') {
    return giveUp(journal, stuck, decision ? `${current.note} An independent reviewer decided ${endsRun(journal, stuck) ? 'to stop' : 'to go on without it'}: ${decision.guidance}` : `${current.note} No independent decision came.`);
  }
  journal.step = { ...stuck, attempt: 1, consulted: true, decision: decision.guidance, note: '' };
  return { remarks: [], amend: decision.spec_amendment };
}

/** Leaves a step that cannot be finished as an open remark, and goes on with the rest. */
function giveUp(journal: Journal, current: Step, why: string): Applied {
  journal.step = null;
  const scope = scopeOf(journal, current.pr);
  const leave = (text: string): Leave[] => [{ scope, text }];
  switch (current.kind) {
    case 'unit':
      if (endsRun(journal, current)) {
        finish(journal, 'failed', `The task was not finished: ${why.replace(/[.\s]+$/, '')}. What was committed is on the local branch ${journal.prs[current.pr ?? 0]?.branch}.`);
        return { remarks: [], undo: 'uncommitted' };
      }
      if (journal.lite) {
        // The pull requests below it are published without the rest of the task, as they were before this part.
        const rest = journal.prs.splice(current.pr ?? 0);
        journal.publish_count = journal.prs.length;
        reviewAgain(journal, journal.prs.map(pr => current.before?.[pr.branch]));
        return { remarks: [whole(`A part of the task is not done: ${rest.map(pr => pr.name).join(', ')}. Why: ${why.replace(/[.\s]+$/, '')}. What was made of it is kept in the repository of the run, under refs/ew/undone.`)], undo: 'all' };
      }
      unitDone(journal, current);
      for (const unit of journal.prs[current.pr ?? 0]?.units ?? []) if (unit.id === current.unit) unit.left = true;
      return { remarks: leave(`Unit ${current.unit} was left before it was done: ${why}`), undo: 'uncommitted' };
    case 'fix-validation':
      if (journal.stage === 'publish') journal.delivery_bug_fixed = true;
      else journal.fix_rounds = LIMITS.fixRounds;
      journal.todo.shift();
      return { remarks: leave(`What QA and the requirements check found could not be fixed: ${why}`), undo: 'all' };
    case 'publish':
      if (journal.pushes) {
        finish(journal, 'published');
        // What GitHub has is older than what the journal knows of the code.
        journal.open = 0;
        return { remarks: leave(`The last fixes are not on GitHub, only on the run's local branches: ${why}`) };
      }
      if (!journal.open) {
        finish(journal, 'not-published', why);
        return { remarks: [] };
      }
      // The pull requests below the one that could not be published are open: they go on without it.
      return { remarks: leave(`Only a part of the stack is published. Not on GitHub: ${publishOnly(journal, journal.open).join(', ')}. Why: ${why}`) };
    default:
      finish(journal, 'published');
      return { remarks: leave(`CI and the bots' comments were not settled: ${why}`), undo: 'all' };
  }
}

/** Goes on with the bottom `count` pull requests alone; returns the names of the others. */
function publishOnly(journal: Journal, count: number): string[] {
  const rest = journal.prs.slice(count, journal.publish_count).map(pr => pr.name);
  Object.assign(journal, { publish_count: count, pushes: 1, todo: journal.stopped ? [] : [{ kind: 'watch' }] });
  return rest;
}

// ---------------------------------------------------------------- validation and publication

export function applyValidation(journal: Journal, current: Step, found: Validation): Leave[] {
  journal.step = null;
  const signIn = found.qa?.sign_in;
  if (signIn) journal.step = step('ask', { stuck: { ...current, requirements: [] }, note: signIn });
  else journal.todo.shift();
  // What the testers saw before a sign-in failed stands, whatever a person answers.
  takeResults(journal, signIn ? (current.scenarios ?? []).filter(key => found.qa?.results.some(r => keyOf(r) === key)) : (current.scenarios ?? []), found.qa);
  const leave: Leave[] = [];
  if (found.requirements) {
    if (current.requirements === null) {
      journal.requirements_checked = true;
      leave.push(...found.requirements.unrequested.map(text => whole(`The change does what no requirement asks: ${text}`)));
    }
    // A recheck judges the fix alone: what else it came upon is told, not fixed, or the rounds would not end.
    else leave.push(...found.requirements.deviations.map(text => whole(`Found while a fix was checked, and not fixed: ${text}`)));
    for (const { id, status, evidence } of found.requirements.items) journal.requirements[id] = { status, evidence };
  }
  // No verdict is no pass, and nothing to fix either.
  for (const id of current.requirements ?? (found.requirements ? journal.requirement_ids : [])) {
    if (found.requirements?.items.some(item => item.id === id)) continue;
    const before = journal.requirements[id];
    journal.requirements[id] = { status: 'unclear', evidence: before ? `It was not met: ${before.evidence} After the fix it was not checked again.` : 'The requirements check gave no verdict on it.' } satisfies Requirement;
  }
  if (signIn) return leave;
  const mayPush = journal.pushes < LIMITS.pushes + LIMITS.ciPushes;
  const left = journal.stage === 'publish' ? !journal.delivery_bug_fixed && mayPush : journal.fix_rounds < LIMITS.fixRounds;
  if (left && anyFinding(journal)) journal.todo.unshift({ kind: 'fix-validation' });
  return leave;
}

/** Writes down what QA found of the scenarios it was asked for, and of the windows on the way. */
function takeResults(journal: Journal, asked: string[], qa: Validation['qa']) {
  for (const s of journal.scenarios.filter(s => asked.includes(keyOf(s)))) {
    const got = qa?.results.find(r => keyOf(r) === keyOf(s));
    const why = got?.observed || qa?.problem || 'blind QA gave no result';
    if (got && got.status !== 'blocked') Object.assign(s, { status: got.status, observed: got.observed });
    else if (s.status === 'fail') Object.assign(s, { status: 'unproven', observed: `It failed: ${s.observed} It could not be checked again: ${why}` });
    // A failure nobody could look at again stays what it was, however often that is tried.
    else if (s.status !== 'unproven' && s.status !== 'unconfirmed') Object.assign(s, { status: 'blocked', observed: why });
    // Looked at again; one that is still wrong is reported anew.
    if (got && got.status !== 'blocked') for (const look of journal.looks) if (look.scenario === keyOf(s) && look.status === 'changed') look.status = 'fixed';
    for (const text of got?.looks ?? []) {
      if (journal.looks.some(l => l.text === text && l.status !== 'fixed' && l.status !== 'changed')) continue;
      journal.looks.push({ id: `L${journal.looks.length + 1}`, scenario: keyOf(s), text, status: 'open', why: '' });
    }
  }
}

export function applyWatch(journal: Journal, current: Step, found: Watched): Leave[] {
  journal.step = null;
  if (found.sign_in) {
    journal.step = step('ask', { stuck: current, note: found.sign_in });
    return [];
  }
  journal.todo = [];
  journal.red = found.red.filter(r => !journal.not_ours.some(n => n.name === r.name && n.at === r.at));
  journal.ci_unsure = found.unsure;
  const listening = journal.pushes < LIMITS.pushes;
  // A comment waits once: those of a push nobody answers any more add up.
  journal.comments_left = found.comments + (listening ? 0 : journal.comments_left);
  const work = listening ? journal.red.length + found.comments > 0 : journal.red.length > 0 && journal.pushes < LIMITS.pushes + LIMITS.ciPushes;
  if (work) {
    journal.delivery_bug_fixed = false;
    journal.todo = [{ kind: 'fix-delivery', only_ci: !listening }];
  }
  return found.remarks.map(whole);
}

/** What the run leaves for a person, told from the journal once it is over. */
export function leftovers(journal: Journal): Leave[] {
  const said = { pass: '', fail: 'does not work', unproven: 'failed, and could not be checked again', blocked: 'was not checked', pending: 'was not checked', unconfirmed: 'failed in QA, but the bug was not confirmed' };
  const met = { met: '', 'not-met': 'is not met', unclear: 'could not be shown met', unconfirmed: 'was reported not met, which was not confirmed' };
  const published = journal.outcome === 'published';
  return [
    ...journal.red.map(r => `CI is still red: ${r.name} (${r.url}).${journal.known_red.includes(r.name) ? ' On an earlier push it failed on the base branch too; nobody compared this one.' : ''}`),
    ...(journal.not_ours.length ? [`These checks fail on the base branch too, so they are not this change's: ${journal.not_ours.map(r => `${r.name} on #${r.pr}`).join(', ')}.`] : []),
    ...journal.ci_unsure,
    ...(journal.comments_left ? [`${journal.comments_left} review comments were left unanswered: they came after the last push the run answers comments for.`] : []),
    ...(journal.unreviewed.length ? [`Pushed for red CI after the bots' last review, so no bot looked at it: ${journal.unreviewed.join(' ')}`] : []),
    ...(published && !journal.lite && !journal.stopped && !journal.requirements_checked ? ['The requirements check (Codex) did not report, so no requirement was checked against the code.'] : []),
  ].map(whole).concat(
    published ? draftReasons(journal, true).map(({ at, why }) => ({ scope: scopeOf(journal, at), text: `This pull request is left a draft: ${why}.` })) : [],
    journal.scenarios.filter(s => said[s.status]).map(s => ({ scope: scopeOf(journal, prOfScenario(journal, s)), text: `QA: scenario ${s.id} (${s.device}), “${s.title}”, ${said[s.status]}${s.observed ? `: ${s.observed}` : '.'}` })),
    journal.looks.filter(l => l.status !== 'fixed').map(l => whole(`QA saw in scenario ${l.scenario}: ${l.text.replace(/[.\s]+$/, '')}.${{ open: '', fixed: '', changed: ' The author changed it, and it was not looked at again', older: ' It was so before this change', left: ' Not fixed' }[l.status]}${l.why && `: ${l.why}`}`)),
    Object.entries(journal.requirements).filter(([, r]) => met[r.status]).map(([id, r]) => whole(`Requirement ${id} ${met[r.status]}: ${r.evidence}`)),
  );
}
