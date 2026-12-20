// Decides after each review round of a "fix until clean" loop of a stage (the plan's, the
// validation fixes'), by the rules the build's loops follow (../review-loop.ts, after revmux's
// references/loop.md): a round with no critical or major finding ends the loop, so do the round
// cap and a review that could not complete; otherwise the round's findings go to the fixer, and
// HEAD is noted so a failed fix can be undone. What the loop leaves open becomes an open remark of
// the whole change, under the loop's `label`. The loop's state lives in loops/<key>.json.
import { emit, input } from 'archon:script';
import { head } from '../build-state.ts';
import { readLoop, writeLoop } from '../stage-loop.ts';
import { addRemarks, WHOLE } from '../remarks.ts';
import { afterReview, type Reviewed, roundsCap } from '../review-loop.ts';

const key = input('key');
const label = input('label');
const text = input('reviewed');
const reviewed = text && text !== 'null' ? (JSON.parse(text) as Reviewed) : null;
const loop = readLoop(key);
const remarks = afterReview(loop, reviewed, roundsCap(input('review_rounds')));
const done = loop.phase === 'done';
if (done) addRemarks(WHOLE, remarks.map(r => `${label}: ${r}`));
else loop.before = head();
writeLoop(key, loop);
emit({ fix: !done, done });
