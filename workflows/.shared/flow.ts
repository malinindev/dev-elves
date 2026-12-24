// What the run does next, and what a finished step changes: the whole order of building, checking
// and publishing, with every limit in one place. It reads and writes the journal only: commands,
// git and GitHub are the work of its callers (engineer-deliver's pick and record).
import { type Journal, keyOf, type Pr, type Red, type Requirement, type Scenario, type Step, type Todo } from './journal.ts';
import { WHOLE } from './remarks.ts';
import { afterFix, afterReview, endLoop, reopen, type Reviewed, startLoop } from './review-loop.ts';

export const LIMITS = {
  /** Failed runs of a pull request's checks before an independent decision; one more fix after it. */
  checks: 5,
  /** Tries of an author's step that left the stack unusable, before an independent decision. */
  attempts: 3,
  /** Review rounds of a pull request, or of one round of fixes after QA; the setting may lower it. */
  reviewRounds: 8,
  /** New starts of a review that died without a result. */
  reviewRestarts: 1,
  /** Rounds of fixes after QA and the requirements check. */
  fixRounds: 3,
  /** Pushes that answer CI and the bots, then pushes for red CI alone. */
  pushes: 3,
  ciPushes: 3,
  /** Reruns of CI for a flaky test. */
  reruns: 2,
  /** After this the run asks a person whether to go on: its only question. */
  hours: 48,
} as const;

export type Leave = { scope: string; text: string };
/** What the caller does besides writing the journal: leave remarks, amend the plan, undo a step. */
export type Applied = { remarks: Leave[]; undo?: 'uncommitted' | 'all'; amend?: string };
/** What the caller saw in the checkout after an author's step. */
export type Facts = {
  /** Why the next step cannot stand on the stack as it is, or ''. */
  problem: string;
  /** Pull requests whose own changes differ from before the step. */
  touched: number[];
  /** Those whose commits differ, also when only a message or the commit they stand on changed. */
  moved: number[];
  files: string[];
  /** The top commit before the step. */
  top: string;
};

export type AuthorResult = {
  status: 'done' | 'stuck' | 'failed';
  summary: string;
  /** fix-review: revmux's rules end the loop; the fix is documentation only; it went beyond the findings. */
  stop: boolean;
  prose_only: boolean;
  widened: boolean;
  /** fix-validation: what the author could not reproduce, with the evidence. */
  unconfirmed: { id: string; why: string }[];
  /** fix-delivery: checks that fail the same way on the base branch, and whether to run CI again. */
  not_ours: { name: string; pr: number }[];
  rerun: boolean;
  /** Anything a person should know, each its own line. */
  remarks: string[];
};
export type Decision = { decision: 'continue' | 'stop'; guidance: string; spec_amendment: string };
/** `advised`: advisory_checks ran; `advice`: their log when they have something to say. */
export type CheckResult = { pr: number; passed: boolean; app_started: boolean; log: string; advised: boolean; advice: string };
export type Validation = {
  qa: { problem: string; results: { id: string; device: string; status: 'pass' | 'fail' | 'blocked'; observed: string; test: string }[] } | null;
  requirements: { items: { id: string; status: 'met' | 'not-met' | 'unclear'; evidence: string }[]; unrequested: string[]; deviations: string[] } | null;
};
/** Recordings asked for that are in neither list did not run; `error` says why. */
export type Replayed = { error: string; passed: string[]; failed: { key: string; error: string }[] };
/** `unsure`: what could not be learnt of CI, true until the next watch; `remarks` stay. */
export type Watched = { red: Red[]; comments: number; unsure: string[]; remarks: string[] };

const step = (kind: Step['kind'], fields: Partial<Step> = {}): Step => ({ kind, attempt: 1, consulted: false, note: '', ...fields });
const scopeOf = (journal: Journal, pr?: number) => (pr === undefined || journal.prs.length < 2 ? WHOLE : (journal.prs[pr]?.name ?? WHOLE));
const whole = (text: string): Leave => ({ scope: WHOLE, text });

// ---------------------------------------------------------------- what the journal says

/** The pull request a scenario belongs to: the highest that holds one of its units, else the top one. */
export function prOfScenario(journal: Journal, scenario: Scenario): number {
  const at = journal.prs.findLastIndex(pr => pr.units.some(u => scenario.units.includes(u.id)));
  return at < 0 ? journal.prs.length - 1 : at;
}
const recorded = (journal: Journal) => journal.scenarios.filter(s => s.status === 'pass' && s.test);
/** The recordings that files changed since they ran may have broken. */
export function touchedScenarios(journal: Journal): string[] {
  const stale = new Set(journal.stale);
  const units = journal.prs.flatMap(pr => pr.units);
  return recorded(journal)
    .filter(s => {
      const files = units.filter(u => s.units.includes(u.id)).flatMap(u => u.files);
      return stale.size > 0 && (!files.length || files.some(f => stale.has(f)));
    })
    .map(keyOf);
}
/** What a round of fixes is for: failing scenarios, and requirements shown not met. */
export const openFindings = (journal: Journal) => ({
  scenarios: journal.scenarios.filter(s => s.status === 'fail'),
  requirements: Object.entries(journal.requirements).filter(([, r]) => r.status === 'not-met').map(([id, r]) => ({ id, evidence: r.evidence })),
});
const anyFinding = (journal: Journal) => openFindings(journal).scenarios.length + openFindings(journal).requirements.length > 0;
/**
 * The pull requests that stay drafts, each with why: a scenario that fails, or whose failure nobody
 * could check again, a unit left undone, the project's checks, a requirement (on the top one, which
 * has all the code), and at the end of the run red CI, unless the author has just seen it red on
 * the base branch too.
 */
export function draftReasons(journal: Journal, atTheEnd = false): { at: number; why: string }[] {
  const { requirements } = openFindings(journal);
  const held: Partial<Record<Scenario['status'], string>> = { fail: 'does not work', unproven: 'failed, and nobody could check it again', pending: 'has a recording that could not be run on the finished code' };
  return journal.prs.slice(0, journal.publish_count).flatMap((pr, at) => {
    const why = [
      ...journal.scenarios.filter(s => prOfScenario(journal, s) === at).flatMap(s => (held[s.status] ? [`QA scenario ${s.id} (${s.device}) ${held[s.status]}`] : [])),
      ...(at === journal.publish_count - 1 ? requirements.map(r => `requirement ${r.id} is not met`) : []),
      ...pr.units.filter(u => u.left).map(u => `unit ${u.id} was not finished`),
      ...(pr.checks_open ? ["the project's checks fail"] : []),
      ...(atTheEnd ? journal.red.filter(r => r.at === at).map(r => `CI is red: ${r.name}`) : []),
    ];
    return why.length ? [{ at, why: why.join('; ') }] : [];
  });
}
export const drafts = (journal: Journal, atTheEnd = false): number[] => draftReasons(journal, atTheEnd).map(d => d.at);

/** The loop whose turn it is, or '': one at a time, the lowest pull request first. */
export function activeLoop(journal: Journal): string {
  if (journal.stage !== 'build') return journal.todo[0]?.kind === 'review' ? journal.todo[0].key : '';
  const at = journal.prs.findIndex(pr => pr.status !== 'done');
  return journal.prs[at]?.status === 'review' ? `pr-${at + 1}` : '';
}
/** The pull request a loop reviews; none for the loop over a round of fixes. */
export const prOfLoop = (key: string) => (key.startsWith('pr-') ? Number(key.slice(3)) - 1 : undefined);
/** The loop to start a review round of now, or ''. One review runs at a time. */
export function reviewToStart(journal: Journal): string {
  const key = activeLoop(journal);
  return !journal.stopped && !journal.job && key && journal.loops[key]?.phase === 'review' ? key : '';
}

// ---------------------------------------------------------------- the next step

/** The next step; moves the journal to its next stage when one is over. */
export function nextStep(journal: Journal, now: number): Step {
  if (journal.stage !== 'finished' && journal.step) return journal.step;
  if (journal.stage !== 'finished' && now >= journal.deadline && !journal.stopped) return step('ask');
  if (journal.stage === 'build') {
    const found = buildStep(journal);
    if (found) return found;
    journal.stage = 'validate';
    journal.todo = [{ kind: 'validate', scenarios: null, requirements: null }];
  }
  while (journal.stage !== 'finished') {
    const [todo] = journal.todo;
    const found = todo && todoStep(journal, todo);
    if (found) return found;
    if (todo) journal.todo.shift();
    else if (journal.stage === 'publish') finish(journal, 'published');
    // Every recording runs once on the finished code before the pull requests are published.
    else if (!journal.replayed) journal.todo.push({ kind: 'replay', all: true });
    else {
      journal.stage = 'publish';
      journal.todo.push({ kind: 'publish' });
    }
  }
  return step('finish');
}

function buildStep(journal: Journal): Step | null {
  const checking = journal.prs.flatMap((pr, at) => (pr.status === 'checking' ? [at] : []));
  // One at a time, but for a fix made on advice: it stands or goes as a whole.
  if (checking.length) return step('check', { prs: journal.advice ? checking : checking.slice(0, 1) });
  const key = activeLoop(journal);
  if (key && journal.loops[key]?.phase === 'fix') return step('fix-review', { key, pr: prOfLoop(key) });
  const building = journal.prs.findIndex(pr => pr.status === 'building');
  const unit = journal.prs[building]?.units.find(u => !u.done);
  if (unit) return step('unit', { pr: building, unit: unit.id });
  return journal.prs.some(pr => pr.status !== 'done') ? step('wait-review') : null;
}

/** The step of a piece of work, or null when nothing is left of it. */
function todoStep(journal: Journal, todo: Todo): Step | null {
  switch (todo.kind) {
    case 'check':
      return todo.prs.length ? step('check', { prs: todo.prs }) : null;
    case 'review': {
      const phase = journal.loops[todo.key]?.phase;
      if (phase === 'fix') return step('fix-review', { key: todo.key });
      return phase === 'review' ? step('wait-review') : null;
    }
    case 'validate': {
      const scenarios = todo.scenarios ?? journal.scenarios.map(keyOf);
      return scenarios.length || todo.requirements === null || todo.requirements.length ? step('validate', { scenarios, requirements: todo.requirements }) : null;
    }
    case 'replay': {
      if (todo.all) journal.replayed = true;
      const scenarios = todo.all ? recorded(journal).map(keyOf) : touchedScenarios(journal);
      if (!scenarios.length) journal.stale = [];
      return scenarios.length ? step('replay', { scenarios }) : null;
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

/** A person's answer to the pause: `true` works on for as long again, `false` publishes what is ready. */
export function answer(journal: Journal, goOn: boolean, now: number): Leave[] {
  journal.step = null;
  if (goOn) {
    journal.deadline = now + LIMITS.hours * 3_600_000;
    return [];
  }
  journal.stopped = true;
  if (journal.pushes > 0) {
    finish(journal, 'published');
    journal.open = 0;
    return [whole('A person stopped the run while it answered CI and the review bots: fixes not pushed yet are only on its local branches.')];
  }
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
    ...(journal.replayed ? [] : [whole('A person stopped the run before QA, the requirements check and their fixes were over.')]),
  ];
}

/**
 * A run that goes on from this journal (take-over.ts): its author has a session of its own and
 * knows nothing of the work yet, and the 48 hours count anew. What ended the earlier run without
 * its pull requests published, a push that did not go through or a person's word, is tried again.
 */
export function goOn(journal: Journal, now: number) {
  journal.new_author = true;
  journal.deadline = now + LIMITS.hours * 3_600_000;
  if (journal.step?.kind === 'ask' || journal.step?.kind === 'finish') journal.step = null;
  if (journal.outcome === 'not-published') Object.assign(journal, { stage: 'publish', todo: [{ kind: 'publish' }], outcome: '', reason: '' });
  if (journal.outcome === 'stopped') Object.assign(journal, { stage: 'build', stopped: false, publish_count: journal.prs.length, outcome: '', reason: '' });
}

// ---------------------------------------------------------------- reviews

/** Applies the background review once it is over; null when it died without a result. */
export function applyReview(journal: Journal, reviewed: Reviewed | null): Leave[] {
  const { key = '', outdated = false } = journal.job ?? {};
  journal.job = null;
  const loop = journal.loops[key];
  if (loop?.phase !== 'review') return [];
  if (!reviewed && loop.restarts < LIMITS.reviewRestarts) {
    loop.restarts += 1;
    return [];
  }
  loop.outdated = false;
  const left = afterReview(loop, reviewed, journal.review_rounds).map(text => ({ scope: scopeOf(journal, prOfLoop(key)), text }));
  if (outdated) left.push(...reviewAgain(journal, key));
  settle(journal, key);
  // Reopened, the loop is not over: what is still open comes with its next round.
  return outdated && loop.phase === 'review' ? [] : left;
}
/** Has the code of a loop that changed since its last round reviewed again: now, or once the findings are answered. */
function reviewAgain(journal: Journal, key: string): Leave[] {
  const loop = journal.loops[key];
  if (loop?.phase === 'fix') loop.outdated = true;
  if (loop?.phase !== 'done') return [];
  if (loop.round >= journal.review_rounds) return unseen(journal, key);
  reopen(loop);
  return [];
}
const unseen = (journal: Journal, key: string): Leave[] => [{ scope: scopeOf(journal, prOfLoop(key)), text: 'This pull request changed after its last review round, so revmux did not see that change.' }];
/** A verdict holds for the code it was given on: what a step changed beside its own subject is reviewed again. */
function outdateReviews(journal: Journal, current: Step, touched: number[]): Leave[] {
  if (journal.stage !== 'build') return [];
  return touched.map(at => `pr-${at + 1}`).filter(key => key !== current.key).flatMap(key => {
    if (journal.job?.key !== key) return reviewAgain(journal, key);
    journal.job.outdated = true;
    return [];
  });
}
/** A pull request whose loop is over is done. */
function settle(journal: Journal, key: string) {
  const pr = journal.prs[prOfLoop(key) ?? -1];
  if (journal.loops[key]?.phase === 'done' && pr?.status === 'review') pr.status = 'done';
}
/**
 * The pull requests to check after a change: those it touched, and the top one, which has all the
 * code and may no longer fit what changed below it. While one above is still to be checked, that
 * check does this. What was said of their failures before no longer holds.
 */
function toCheck(journal: Journal, touched: number[]): number[] {
  if (!touched.length) return [];
  const ahead = journal.stage === 'build' && journal.prs.some((pr, at) => at > Math.max(...touched) && ['building', 'checking'].includes(pr.status));
  const prs = [...new Set([...touched, ...(ahead ? [] : [journal.prs.length - 1])])].sort((a, b) => a - b);
  for (const at of prs) Object.assign(journal.prs[at] as Pr, { checks_open: '', app_started: false });
  return prs;
}
/** What a fix changed: code, and the commits alone below it. Those above a changed one move by the rebase only. */
const changed = ({ touched, moved }: Facts) => [...moved.filter(at => at < Math.min(...touched)), ...touched];
/** Has the checks run on what a fix changed, before anything stands on it. */
function recheck(journal: Journal, touched: number[]) {
  const prs = toCheck(journal, touched);
  if (journal.stage === 'build') {
    for (const pr of prs.map(at => journal.prs[at] as Pr)) if (pr.status !== 'building') pr.status = 'checking';
    return;
  }
  const [todo] = journal.todo;
  if (todo?.kind === 'check') todo.prs = [...new Set([...todo.prs, ...prs])].sort((a, b) => a - b);
  else if (prs.length) journal.todo.unshift({ kind: 'check', prs });
}

export function applyChecks(journal: Journal, current: Step, results: CheckResult[]): Applied {
  journal.step = null;
  for (const r of results) {
    const pr = journal.prs[r.pr] as Pr;
    if (r.app_started) pr.app_started = true;
    if (r.advised) pr.advised = true;
    if (r.passed) pr.checks_open = '';
  }
  const failed = results.find(r => !r.passed && !journal.prs[r.pr]?.checks_open);
  const { advice } = journal;
  journal.advice = null;
  if (failed && advice?.prs?.includes(failed.pr)) {
    // The code passed before that fix, which nobody had to make: it goes, and the same checks run again.
    return { remarks: [{ scope: scopeOf(journal, advice.pr), text: `The fix for what the project's advisory checks said broke the project's other checks and was taken back. What was said: ${advice.log} What broke: ${failed.log}` }], undo: 'all' };
  }
  if (failed) {
    const pr = journal.prs[failed.pr] as Pr;
    pr.failed_checks += 1;
    const fix = step('fix-checks', { pr: failed.pr, log: failed.log });
    if (pr.failed_checks < LIMITS.checks) journal.step = fix;
    else if (pr.failed_checks === LIMITS.checks) journal.step = step('consult', { stuck: fix, note: `The project's checks of this pull request failed ${LIMITS.checks} times. The last log: ${failed.log}` });
    else pr.checks_open = `The project's checks still fail after ${pr.failed_checks} runs and an independent decision. The last log: ${failed.log}`;
    return { remarks: [] };
  }
  // Answered once, whatever the answer is: the same checks then run again and find it advised.
  const said = results.find(r => r.advice);
  const passed = (pr: Pr, at: number) => results.some(r => r.pr === at && r.passed) || (['review', 'done'].includes(pr.status) && !pr.checks_open);
  if (said) journal.step = step('advice', { pr: said.pr, log: said.advice, prs: journal.prs.flatMap((pr, at) => (passed(pr, at) ? [at] : [])) });
  else if (journal.stage !== 'build') journal.todo.shift();
  else {
    for (const at of current.prs ?? []) {
      const key = `pr-${at + 1}`;
      (journal.prs[at] as Pr).status = 'review';
      journal.loops[key] ??= startLoop(key, '', '');
      settle(journal, key);
    }
  }
  return { remarks: [] };
}

// ---------------------------------------------------------------- the author

/** Applies an author's step. One whose work nothing can stand on is tried again, then gets a decision. */
export function applyAuthor(journal: Journal, current: Step, result: AuthorResult | null, facts: Facts): Applied {
  // The session that answered has read what the change is.
  if (result) journal.new_author = false;
  const problem = !result ? 'The step ended without an answer.' : result.status === 'failed' ? result.summary || 'The step failed.' : result.status === 'done' ? facts.problem : '';
  if (problem && current.attempt < LIMITS.attempts) {
    journal.step = { ...current, attempt: current.attempt + 1, note: `The attempt before did not hold: ${problem}` };
    return { remarks: [] };
  }
  if (!result || problem || result.status === 'stuck') {
    const why = problem || result?.summary || 'The step is stuck.';
    if (current.consulted) return giveUp(journal, current, why);
    journal.step = step('consult', { stuck: current, note: why });
    return { remarks: [] };
  }
  journal.step = null;
  if (journal.stage !== 'build') journal.stale = [...new Set([...journal.stale, ...facts.files])];
  const scope = scopeOf(journal, current.pr);
  const others = current.kind === 'unit' ? facts.touched.filter(at => at !== current.pr) : facts.touched;
  const said = [...result.remarks.map(text => ({ scope, text })), ...alsoChanged(journal, current, others, facts.files)];
  switch (current.kind) {
    case 'unit':
      unitDone(journal, current, facts.files);
      // A unit may correct a pull request below it, which is then checked again.
      recheck(journal, others);
      return { remarks: [...said, ...(facts.files.length ? [] : [{ scope, text: `Unit ${current.unit} changed nothing: ${result.summary}` }])] };
    case 'fix-checks':
      // A check may be about the commits alone, such as their messages.
      if (facts.moved.length) recheck(journal, changed(facts));
      // The run started on code these checks pass on, so the author's word alone does not excuse a failure.
      else if (!current.consulted) journal.step = step('consult', { stuck: current, note: `The author changed nothing and says of the failed checks: ${result.summary}` });
      else (journal.prs[current.pr ?? 0] as Pr).checks_open = `The project's checks fail, and neither the author nor an independent reviewer found what to change: ${result.summary}`;
      return { remarks: said };
    case 'advice':
      if (facts.moved.length) {
        journal.advice = current;
        recheck(journal, changed(facts));
      }
      return { remarks: said };
    case 'fix-review':
      return { remarks: [...said, ...reviewFixed(journal, current, result, facts).map(text => ({ scope, text }))] };
    case 'fix-validation':
      validationFixed(journal, result, facts);
      return { remarks: said };
    case 'publish':
      journal.pushes += 1;
      Object.assign(journal, { red: [], not_ours: [], ci_unsure: [], unpushed: [], unreviewed: [...journal.unreviewed, ...journal.unpushed] });
      // What a hook refused was fixed on the way: the recordings of those files run again.
      journal.todo = journal.stopped ? [] : [...(touchedScenarios(journal).length ? [{ kind: 'replay' as const, all: false }] : []), { kind: 'watch' }];
      return { remarks: said };
    case 'fix-delivery':
      deliveryFixed(journal, current, result, facts);
      return { remarks: said };
    default:
      throw new Error(`${current.kind} is not an author's step`);
  }
}

/** Notes that a step changed these pull requests: their units hold its files too, and their reviews are out of date. */
function alsoChanged(journal: Journal, current: Step, prs: number[], files: string[]): Leave[] {
  for (const unit of prs.flatMap(at => journal.prs[at]?.units ?? [])) unit.files = [...new Set([...unit.files, ...files])];
  return outdateReviews(journal, current, prs);
}
/** What a unit given up had already committed stays: a pull request below that it changed is checked and reviewed again. */
export function unitLeft(journal: Journal, current: Step, facts: Facts): Leave[] {
  const others = facts.touched.filter(at => at !== current.pr);
  for (const unit of journal.prs[current.pr ?? 0]?.units ?? []) if (unit.id === current.unit) unit.files = facts.files;
  const left = alsoChanged(journal, current, others, facts.files);
  recheck(journal, others);
  return left;
}

function unitDone(journal: Journal, current: Step, files: string[]) {
  const pr = journal.prs[current.pr ?? 0] as Pr;
  for (const unit of pr.units.filter(u => u.id === current.unit)) Object.assign(unit, { done: true, files });
  if (pr.units.every(u => u.done)) pr.status = 'checking';
}

function reviewFixed(journal: Journal, current: Step, result: AuthorResult, facts: Facts): string[] {
  const key = current.key ?? '';
  const loop = journal.loops[key];
  if (!loop) throw new Error(`No review loop ${key}`);
  // A round on code the fix did not change could only repeat itself.
  const stop = result.stop || !facts.touched.length;
  const texts = afterFix(loop, { status: stop ? 'stop' : 'fixed', summary: result.summary, prose_only: result.prose_only, widened: result.widened });
  recheck(journal, facts.touched);
  const again = loop.outdated && loop.phase === 'done' ? reviewAgain(journal, key).map(leave => leave.text) : [];
  settle(journal, key);
  // Reopened, the loop has not stopped: the next round raises what is still open.
  return loop.phase === 'review' ? [] : [...texts, ...again];
}

/** The last round of fixes starts with an independent look at what survived the ones before. */
export const needsLook = (journal: Journal, current: Step) =>
  current.kind === 'fix-validation' && journal.stage === 'validate' && journal.fix_rounds === LIMITS.fixRounds - 1 && !current.consulted;
export const lookFirst = (current: Step): Step =>
  step('consult', { stuck: current, note: `These findings survived ${LIMITS.fixRounds - 1} rounds of fixes, and one round is left. Find the real cause of each and say what to change.` });

function validationFixed(journal: Journal, result: AuthorResult, facts: Facts) {
  journal.todo.shift();
  if (journal.stage === 'publish') journal.delivery_bug_fixed = true;
  else journal.fix_rounds += 1;
  for (const { id, why } of result.unconfirmed) {
    for (const s of openFindings(journal).scenarios.filter(s => s.id === id || keyOf(s) === id)) Object.assign(s, { status: 'unconfirmed', observed: `${s.observed} The author could not reproduce it: ${why}` });
    const requirement = journal.requirements[id];
    if (requirement?.status === 'not-met') Object.assign(requirement, { status: 'unconfirmed', evidence: `${requirement.evidence} The author's evidence against it: ${why}` });
  }
  if (!facts.touched.length) return;
  const { scenarios, requirements } = openFindings(journal);
  const work: Todo[] = [{ kind: 'check', prs: toCheck(journal, facts.touched) }];
  if (journal.stage === 'validate') {
    const key = `fixes-${journal.fix_rounds}`;
    journal.loops[key] = { ...startLoop(key, '', ''), since: facts.top };
    work.push({ kind: 'review', key });
  }
  work.push({ kind: 'validate', scenarios: scenarios.map(keyOf), requirements: requirements.map(r => r.id) });
  if (journal.replayed) work.push({ kind: 'replay', all: false });
  if (journal.stage === 'publish') {
    if (!journal.todo.some(t => t.kind === 'publish')) journal.todo.unshift({ kind: 'publish' });
    if (journal.pushes >= LIMITS.pushes) journal.unpushed.push(result.summary);
  }
  journal.todo = [...work, ...journal.todo];
}

function deliveryFixed(journal: Journal, current: Step, result: AuthorResult, facts: Facts) {
  const baseline = (r: Red) => result.not_ours.some(each => each.name === r.name && each.pr === r.pr);
  journal.not_ours.push(...journal.red.filter(baseline));
  journal.known_red = [...new Set([...journal.known_red, ...journal.not_ours.map(r => r.name)])];
  journal.red = journal.red.filter(r => !baseline(r));
  if (!current.only_ci) journal.comments_left = 0;
  journal.todo = [];
  if (facts.moved.length) {
    if (journal.pushes >= LIMITS.pushes) journal.unpushed.push(result.summary);
    journal.todo = [{ kind: 'check', prs: toCheck(journal, changed(facts)) }, { kind: 'replay', all: false }, { kind: 'publish' }];
  } else if (result.rerun && journal.reruns < LIMITS.reruns) {
    journal.reruns += 1;
    journal.todo = [{ kind: 'watch' }];
  }
}

export function applyDecision(journal: Journal, current: Step, decision: Decision | null): Applied {
  const stuck = current.stuck as Step;
  if (decision?.decision !== 'continue') {
    return giveUp(journal, stuck, decision ? `${current.note} An independent reviewer decided to go on without it: ${decision.guidance}` : `${current.note} No independent decision came.`);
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
      unitDone(journal, current, []);
      for (const unit of journal.prs[current.pr ?? 0]?.units ?? []) if (unit.id === current.unit) unit.left = true;
      return { remarks: leave(`Unit ${current.unit} was left before it was done: ${why}`), undo: 'uncommitted' };
    case 'fix-checks':
      (journal.prs[current.pr ?? 0] as Pr).checks_open = `The project's checks still fail: ${why}`;
      return { remarks: [], undo: 'all' };
    case 'advice':
      return { remarks: leave(`What the project's advisory checks said was not answered: ${why} Their log: ${current.log}`), undo: 'all' };
    case 'fix-review': {
      const loop = journal.loops[current.key ?? ''];
      const texts = loop ? endLoop(loop, 'stopped: the findings could not be fixed', `The review findings could not be fixed: ${why}`) : [];
      settle(journal, current.key ?? '');
      return { remarks: [...texts.flatMap(leave), ...(loop?.outdated ? unseen(journal, loop.key) : [])], undo: 'all' };
    }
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
  journal.todo.shift();
  const asked = journal.scenarios.filter(s => current.scenarios?.includes(keyOf(s)));
  for (const s of asked) {
    const got = found.qa?.results.find(r => keyOf(r) === keyOf(s));
    const why = got?.observed || found.qa?.problem || 'blind QA gave no result';
    if (got && got.status !== 'blocked') Object.assign(s, { status: got.status, observed: got.observed, test: got.test });
    else if (s.status === 'fail') Object.assign(s, { status: 'unproven', observed: `It failed: ${s.observed} It could not be checked again: ${why}` });
    else Object.assign(s, { status: 'blocked', observed: why });
  }
  const leave: Leave[] = [];
  if (found.requirements) {
    if (current.requirements === null) {
      journal.requirements_checked = true;
      leave.push(...found.requirements.unrequested.map(text => whole(`The change does what no requirement asks: ${text}`)), ...found.requirements.deviations.map(text => whole(`The change departs from the plan: ${text}`)));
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
  const mayPush = journal.pushes < LIMITS.pushes + LIMITS.ciPushes || journal.todo.some(t => t.kind === 'publish');
  const left = journal.stage === 'publish' ? !journal.delivery_bug_fixed && mayPush : journal.fix_rounds < LIMITS.fixRounds;
  if (left && anyFinding(journal)) journal.todo.unshift({ kind: 'fix-validation' });
  return leave;
}

export function applyReplay(journal: Journal, current: Step, found: Replayed): Leave[] {
  journal.step = null;
  journal.todo.shift();
  journal.stale = [];
  // A tester judges a recording that fails once: the app may be right and the recording old. Until then it failed.
  for (const { key, error } of found.failed) for (const s of journal.scenarios.filter(each => keyOf(each) === key)) Object.assign(s, { status: 'fail', observed: `Its recording failed on the finished code: ${error}` });
  // One that did not run says nothing of the finished code, so its earlier pass does not hold either.
  const known = new Set([...found.passed, ...found.failed.map(f => f.key)]);
  const unrun = (current.scenarios ?? []).filter(key => !known.has(key));
  for (const s of journal.scenarios.filter(each => unrun.includes(keyOf(each)))) Object.assign(s, { status: 'pending', observed: 'Its recording could not be run on the finished code.' });
  const again = [...found.failed.map(f => f.key), ...unrun];
  if (again.length) journal.todo.unshift({ kind: 'validate', scenarios: again, requirements: [] });
  return found.error ? [whole('The replay of the QA recordings did not complete; why is in qa/replay.md of the run.')] : [];
}

export function applyWatch(journal: Journal, found: Watched): Leave[] {
  journal.step = null;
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
    ...(published && !journal.stopped && !journal.requirements_checked ? ['The requirements check (Codex) did not report, so no requirement was checked against the code.'] : []),
  ].map(whole).concat(
    published ? draftReasons(journal, true).map(({ at, why }) => ({ scope: scopeOf(journal, at), text: `This pull request is left a draft: ${why}.` })) : [],
    journal.prs.flatMap((pr, at) => (pr.checks_open ? [{ scope: scopeOf(journal, at), text: pr.checks_open }] : [])),
    journal.scenarios.filter(s => said[s.status]).map(s => ({ scope: scopeOf(journal, prOfScenario(journal, s)), text: `QA: scenario ${s.id} (${s.device}), “${s.title}”, ${said[s.status]}${s.observed ? `: ${s.observed}` : '.'}` })),
    Object.entries(journal.requirements).filter(([, r]) => met[r.status]).map(([id, r]) => whole(`Requirement ${id} ${met[r.status]}: ${r.evidence}`)),
  );
}
