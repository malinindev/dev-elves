// Takes what each lane's tester gave back for its group: the results the pack can accept, and
// the checks it puts back in the lane's queue with why. Read from the node-outcome listing, so a
// tester that was skipped or gave no answer counts as one without results.
import { emit, input } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { MAX_LANES, QA_DIR } from '../../.shared/qa-app.ts';
import { type Answer, hasSecondUser, lanesFinished, recordLane } from '../../.shared/qa-lanes.ts';

const dir = QA_DIR();
const lanes = Number(input('lanes'));
/** The loop whose testers this step reads: `testers`, or `testers-resumed` after a tester failed. */
const group = input('group');
for (let lane = 1; lane <= Math.min(lanes, MAX_LANES); lane += 1) {
  recordLane(lane, latestOutput(`${group}.tester-${lane}`) as { results: Answer[]; summary: string } | null, hasSecondUser(lane, dir), dir);
}
emit({ finished: lanesFinished(lanes, dir) });
