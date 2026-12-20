// After the fixer of a stage's "fix until clean" loop, by ../review-loop.ts's afterFix: a fix that
// reports it failed is undone, and the next round's findings get one more fix (within the round
// cap); a stalled one (the same finding back with no fewer gating
// findings) ends the loop, and so does a round whose every gating finding the goal puts out of
// scope. A fix that holds keeps its moves for placing. The fixer's answer is read from the
// node-outcome listing (`fixer`, its step path). A fixer that fails outright fails the whole loop
// group instead, and the step after the group (loop-ended) leaves what stays open. `revert` is
// false where the fixer changes no commit.
// It runs every round; after a round that ended the loop (`ended`) it only says the loop is done.
import { emit, input } from 'archon:script';
import { addMoves, discardTo, read, write } from '../build-state.ts';
import { latestOutput } from '../outcomes.ts';
import { addRemarks, WHOLE } from '../remarks.ts';
import { afterFix, type Fixed } from '../review-loop.ts';
import { readLoop, writeLoop } from '../stage-loop.ts';

/** The loop's answer after this round's fix. */
function judge(): boolean {
  const key = input('key');
  const label = input('label');
  const answer = latestOutput(input('fixer')) as Partial<Fixed> | null;
  const fixed: Fixed | null = answer?.status
    ? { summary: '', code: 0, repeated: [], excluded: [], prose_only: false, widened: false, moves: [], ...answer, status: answer.status }
    : null;
  const loop = readLoop(key);
  const { remarks, undo } = afterFix(loop, fixed);
  if (undo && input('revert') === 'true' && loop.before) discardTo(loop.before);
  else if (fixed?.moves.length) {
    const state = read();
    addMoves(state, fixed.moves);
    write(state);
  }
  const done = loop.phase === 'done';
  if (done) addRemarks(WHOLE, remarks.map(r => `${label}: ${r}`));
  writeLoop(key, loop);
  return done;
}

// The round ended the loop itself (`ended`), so no fix ran: nothing to judge.
emit({ done: input('ended') === 'true' || judge() });
