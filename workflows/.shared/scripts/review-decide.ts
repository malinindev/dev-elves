// Decides after each round of a "fix until clean" loop (the plan's, the validation fixes'), by
// revmux's loop rules (references/loop.md): a round with no critical or major finding ends the
// loop; so does one whose gating findings did not go down from the round before (the fixes are not
// landing), the round cap, or a review that could not complete. What the loop leaves open becomes
// an open remark of the whole change, under the loop's `label`.
import { emit, input } from 'archon:script';
import { addRemarks, WHOLE } from '../remarks.ts';
import { findingLines, type Reviewed, roundsCap } from '../review-loop.ts';

const reviewed = JSON.parse(input('reviewed')) as Reviewed & { round: number };
const previous = input('previous');
const label = input('label');
const gating = (f: { severity: string }) => f.severity === 'critical' || f.severity === 'major';
const stop = (remarks: string[]) => {
  addRemarks(WHOLE, remarks);
  emit({ fix: false, done: true, blocking: reviewed.blocking });
};
const minors = () => findingLines(reviewed.list, f => !gating(f)).map(f => `${label}: ${f}`);
const open = (why: string) => findingLines(reviewed.list, gating).map(f => `${label}: ${f}: still open ${why}`);

if (!reviewed.complete) {
  stop([`${label} (revmux) could not complete, so the run went on without a clean review: ${reviewed.report || 'no report'}`]);
} else if (reviewed.blocking === 0) {
  stop(minors());
} else if (previous !== '' && reviewed.blocking >= Number(previous)) {
  stop([...open(`after round ${reviewed.round}: the critical and major findings did not go down after a fix`), ...minors()]);
} else if (reviewed.round >= roundsCap(input('review_rounds'))) {
  stop([...open(`after ${reviewed.round} review rounds, the cap`), ...minors()]);
} else {
  emit({ fix: true, done: false, blocking: reviewed.blocking });
}
