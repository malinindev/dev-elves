// Applies one iteration of the build. ce-work builds a pull request's units in one session and
// commits each after the plan's verification contract passed; when it is stuck, an independent
// decision says how to go on, and past those decisions the units count as done with an open
// remark, never a stop. A phase of a pull request's review loop goes by revmux's loop rules
// (review-loop.ts); what a loop leaves open becomes that pull request's open remarks.
import { execFileSync } from 'node:child_process';
import { emit, input, refuse } from 'archon:script';
import { addMoves, amendSpec, discardTo, head, MAX_CONSULTS, type Move, pullRequests, read, write } from '../../.shared/build-state.ts';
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
  if (!loop) {
    refuse(`phase ${phase} before the pull request's loop started`);
  } else if (phase === 'work') {
    worked(pr, loop, parse<Implemented>(input('implemented')), parse<Consulted>(input('consulted')));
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

/** After ce-work's session on a pull request's pending units. */
function worked(pr: PullRequest, loop: Loop, result: Implemented | null, decision: Consulted | null) {
  addMoves(state, result?.moves ?? []);
  const pending = pr.units.filter(u => u.status === 'pending');
  const finish = (remarks: string[]) => {
    for (const unit of pending) unit.status = 'done';
    state.last_done = pending.at(-1)?.id ?? state.last_done;
    loop.guidance = '';
    loop.phase = 'simplify';
    addRemarks(pr.scope, remarks);
  };
  if (!result || result.status !== 'complete') {
    const blocker = result?.blocker || result?.spec_conflict || 'the implementation step failed';
    if (decision) {
      loop.consults = (loop.consults ?? 0) + 1;
      if (decision.spec_amendment) amendSpec(pending.map(u => u.id).join(', '), decision.spec_amendment);
    }
    if (decision?.decision === 'continue') {
      loop.guidance = decision.guidance;
      return;
    }
    // The run goes on without the rest: the pull request's review and its remarks say what is missing.
    const why = decision ? `An independent reviewer decided to go on without it: ${decision.guidance}` : `No independent decision is left of the ${MAX_CONSULTS} a pull request gets.`;
    // What it left uncommitted does not leak into the review; its commits stay.
    discardTo('HEAD');
    finish([`The build of ${pending.map(u => u.id).join(', ')} stopped before it was done: ${blocker} ${why}`]);
    return;
  }
  // ce-work commits each unit; what it left uncommitted is no unit's work.
  const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim();
  if (dirty) discardTo('HEAD');
  finish([
    ...(dirty ? [`The build left changes uncommitted, and they were removed: ${dirty.split('\n').join(', ')}.`] : []),
    ...(head() === loop.start ? [`The build made no commit for ${pending.map(u => u.id).join(', ')}: ce-work reported them complete with nothing to change. ${result.summary}`.trim()] : []),
  ]);
}
type PullRequest = ReturnType<typeof pullRequests>[number];
type Loop = NonNullable<State['loops'][number]>;
type State = ReturnType<typeof read>;
