// After the planner answered a review round: a fix that failed gets one more round, and one that
// stopped by revmux's rules ends the loop. Runs every round, so the loop's end condition always has
// its answer: after a round that ended the loop itself (`ended`) no fix ran, and it only says so.
import { emit, input } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { readLoop, writeLoop } from '../../.shared/plan-loop.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { afterFix, type Fixed } from '../../.shared/review-loop.ts';

function judge(): boolean {
  const answer = latestOutput('review.revise') as (Pick<Fixed, 'status' | 'summary'> & { remarks?: string[] }) | null;
  // What goes beyond the task is a person's to weigh, not the plan's to grow by.
  addRemarks(WHOLE, (answer?.remarks ?? []).map(text => `Plan review, beyond the task: ${text}`));
  const loop = readLoop();
  const remarks = afterFix(loop, answer && { ...answer, prose_only: false, widened: false });
  // The plan was not fixed: the next round reviews it as it is, so its findings come again.
  if (loop.phase === 'fix') loop.phase = 'review';
  writeLoop(loop, remarks);
  return loop.phase === 'done';
}

emit({ done: input('ended') === 'true' || judge() });
