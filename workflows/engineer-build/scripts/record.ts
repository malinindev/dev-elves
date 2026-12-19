// Applies one iteration of the build. A unit is done once its checks pass, gets another attempt
// with the log while they fail, and an independent decision when its implementer is stuck; past
// those limits it counts as done with an open remark, never a stop. A phase of a pull request's
// review loop goes by revmux's loop rules (review-loop.ts); what a loop leaves open becomes that
// pull request's open remarks.
import { execFileSync } from 'node:child_process';
import { emit, input, refuse } from 'archon:script';
import { addMoves, amendSpec, discardTo, MAX_ATTEMPTS, MAX_CONSULTS, type Move, pullRequests, read, write } from '../../.shared/build-state.ts';
import { addRemarks } from '../../.shared/remarks.ts';
import { afterChecks, afterFix, afterReview, type Fixed, type Reviewed, roundsCap } from '../../.shared/review-loop.ts';

type Implemented = { status: 'complete' | 'blocked' | 'failed'; summary: string; blocker: string; spec_conflict: string; moves?: Move[] };
type Consulted = { decision: 'continue' | 'stop'; guidance: string; spec_amendment: string };
type Checked = { ran: boolean; passed: boolean; log: string };
const parse = <T>(text: string): T | null => (text && text !== 'null' ? (JSON.parse(text) as T) : null);

const state = read();
const phase = input('phase');
const prs = pullRequests(state);
const at = prs.findIndex((_, index) => state.loops[index]?.phase !== 'done');
const progress = () => {
  const done = state.units.filter(u => u.status === 'done').length;
  emit({ finished: phase === 'finished', done, total: state.units.length });
};

if (phase === 'finished' || state.applied.includes(state.token)) {
  progress();
} else if (at < 0) {
  refuse(`phase ${phase} with every pull request of the build finished`);
} else {
  state.applied.push(state.token);
  const pr = prs[at];
  const loop = state.loops[at];
  const checked = parse<Checked>(input('checked'));
  if (phase === 'implement') {
    const unit = state.units.find(u => u.id === input('unit'));
    if (!unit) refuse(`unknown unit ${input('unit')}`);
    else implemented(unit, pr.scope, parse<Implemented>(input('implemented')), parse<Consulted>(input('consulted')), checked);
  } else if (!loop) {
    refuse(`phase ${phase} before the pull request's loop started`);
  } else if (phase === 'simplify') {
    afterChecks(loop, checked);
    loop.phase = 'review';
  } else if (phase === 'review') {
    addRemarks(loop.scope, afterReview(loop, parse<Reviewed>(input('reviewed')), roundsCap(input('review_rounds'))));
  } else if (phase === 'fix') {
    const fixed = parse<Fixed>(input('fixed'));
    const { remarks, undo } = afterFix(loop, fixed);
    if (undo && loop.before) discardTo(loop.before);
    else {
      afterChecks(loop, checked);
      addMoves(state, fixed?.moves ?? []);
    }
    addRemarks(loop.scope, remarks);
  } else {
    refuse(`unknown phase ${phase}`);
  }
  write(state);
  progress();
}

function implemented(unit: State['units'][number], scope: string, result: Implemented | null, decision: Consulted | null, checks: Checked | null) {
  addMoves(state, result?.moves ?? []);
  const finish = () => {
    unit.status = 'done';
    state.last_done = unit.id;
  };
  if (!result || result.status !== 'complete') {
    const blocker = result?.blocker || result?.spec_conflict || 'the implementation step failed';
    if (decision) {
      unit.consults += 1;
      if (decision.spec_amendment) amendSpec(unit.id, decision.spec_amendment);
    }
    if (decision?.decision === 'continue') {
      unit.mode = 'retry';
      unit.guidance = decision.guidance;
      return;
    }
    // The run goes on without the unit's rest: the pull request's review and its remarks say what is missing.
    const why = decision ? `An independent reviewer decided to go on without it: ${decision.guidance}` : `No independent decision is left of the ${MAX_CONSULTS} a unit gets.`;
    // What it left uncommitted does not leak into the next unit; its commits stay.
    discardTo('HEAD');
    finish();
    addRemarks(scope, [`Unit ${unit.id} (${unit.title}) stopped before it was done: ${blocker} ${why}`]);
    return;
  }
  unit.guidance = '';
  // A unit ends in its commit: changes left uncommitted get another attempt, and a unit that
  // changed nothing is done with a remark that says so.
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty && unit.attempts + 1 < MAX_ATTEMPTS) {
    unit.attempts += 1;
    unit.mode = 'retry';
    unit.findings = `The unit's changes are not committed: ${dirty.split('\n').join(', ')}. Commit what belongs to the unit and remove the rest.`;
    return;
  }
  if (dirty) {
    discardTo('HEAD');
    addRemarks(scope, [`Unit ${unit.id} (${unit.title}) left changes uncommitted after its last attempt, and they were removed: ${dirty.split('\n').join(', ')}.`]);
  }
  if (unit.start_sha && execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() === unit.start_sha) {
    addRemarks(scope, [`Unit ${unit.id} (${unit.title}) made no commit: the implementer reported it complete with nothing to change. ${result.summary}`.trim()]);
  }
  if (!checks || checks.passed) {
    unit.findings = '';
    finish();
    return;
  }
  unit.attempts += 1;
  unit.mode = 'retry';
  unit.findings = `The project's checks failed after this unit. Read the log: ${checks.log}`;
  // Past the attempts, the pull request's review loop gets the failing checks with its findings,
  // and its remarks say when they still fail at its end.
  if (unit.attempts >= MAX_ATTEMPTS) finish();
}
type State = ReturnType<typeof read>;
