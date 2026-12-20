// Takes what each lane's tester gave back for its group: the results the pack can accept, and
// the checks it puts back in the lane's queue with why. Read from the node-outcome listing, so a
// tester that was skipped or gave no answer counts as one without results. An app that stopped
// during the session is started again here, between sessions, and what was seen on it is checked
// again; when it does not start, the checks left stand as not checked.
import { join } from 'node:path';
import { emit, input, packDir } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { type Answer, lanesFinished, recordSessions } from '../../.shared/qa-lanes.ts';

const dir = QA_DIR();
const lanes = Number(input('lanes'));
/** The loop whose testers this step reads: `testers`, or `testers-resumed` after a tester failed. */
const group = input('group');
await recordSessions(lanes, lane => latestOutput(`${group}.tester-${lane}`) as { results: Answer[]; summary: string } | null, join(packDir(), '.shared', 'qa-tool-guard.ts'), dir);
emit({ finished: lanesFinished(lanes, dir) });
