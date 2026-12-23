// Decides after each review round of the plan, by the rules every review loop follows
// (.shared/review-loop.ts, after revmux's references/loop.md): a round with no critical or major
// finding ends the loop, so do the round cap and a review that could not complete; otherwise the
// findings go to the planner.
import { emit, input } from 'archon:script';
import { readLoop, writeLoop } from '../../.shared/plan-loop.ts';
import { afterReview, PLAN_ROUNDS, type Reviewed, roundsCap } from '../../.shared/review-loop.ts';

const text = input('reviewed');
const loop = readLoop();
const remarks = afterReview(loop, text && text !== 'null' ? (JSON.parse(text) as Reviewed) : null, roundsCap(input('plan_review_rounds'), PLAN_ROUNDS));
writeLoop(loop, remarks);
emit({ fix: loop.phase !== 'done', done: loop.phase === 'done' });
