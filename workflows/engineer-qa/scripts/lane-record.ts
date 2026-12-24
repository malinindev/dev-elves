// Takes what each lane's tester gave back for its checks: the results, and the checks that go back
// into the lane's queue with why. Read from the node-outcome listing, so a tester that was skipped
// or gave no answer counts as one without results.
import { emit, input } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { type Answer, lanesFinished, recordSessions } from '../../.shared/qa-lanes.ts';

const lanes = Number(input('lanes'));
await recordSessions(lanes, lane => latestOutput(`testers.tester-${lane}`) as { results: Answer[]; summary: string } | null);
emit({ finished: lanesFinished(lanes) });
