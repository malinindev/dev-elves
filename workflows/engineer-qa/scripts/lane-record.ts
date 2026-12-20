// Takes what each lane's tester gave back for its group: the results the pack can accept, and
// the checks it puts back in the lane's queue with why. Read from the node-outcome listing, so a
// tester that was skipped or gave no answer counts as one without results. An app that stopped
// during the session is started again here, between sessions, and what was seen on it is checked
// again; when it does not start, the checks left stand as not checked.
import { join } from 'node:path';
import { emit, input, packDir } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { appsDown, MAX_LANES, QA_DIR, restartApps } from '../../.shared/qa-app.ts';
import { abandonLanes, type Answer, hasSecondUser, lanesFinished, recordLane } from '../../.shared/qa-lanes.ts';

const dir = QA_DIR();
const lanes = Number(input('lanes'));
/** The loop whose testers this step reads: `testers`, or `testers-resumed` after a tester failed. */
const group = input('group');
const stopped = (await appsDown()).join(', ');
for (let lane = 1; lane <= Math.min(lanes, MAX_LANES); lane += 1) {
  recordLane(lane, latestOutput(`${group}.tester-${lane}`) as { results: Answer[]; summary: string } | null, hasSecondUser(lane, dir), dir, stopped);
}
if (stopped && !lanesFinished(lanes, dir)) {
  // Under the step's 30 minutes: the seed takes up to 5, each app up to 5 more.
  const failed = await restartApps(join(packDir(), '.shared', 'qa-tool-guard.ts'), Date.now() + 25 * 60_000);
  if (failed) abandonLanes(lanes, `the app (${stopped}) stopped during QA and did not start again: ${failed.slice(0, 1000)}`, dir);
}
emit({ finished: lanesFinished(lanes, dir) });
