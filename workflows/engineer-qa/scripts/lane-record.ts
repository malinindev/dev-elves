// Takes what each lane's tester gave back for its group: the results the pack can accept, and
// the checks it puts back in the lane's queue with why. Read from the node-outcome listing, so a
// tester that failed outright counts as one that gave no answer rather than failing QA.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { MAX_LANES, QA_DIR } from '../../.shared/qa-app.ts';
import { type Answer, lanesFinished, recordLane } from '../../.shared/qa-lanes.ts';

const dir = QA_DIR();
const lanes = Number(input('lanes'));
for (let lane = 1; lane <= Math.min(lanes, MAX_LANES); lane += 1) {
  const accounts = join(dir, 'lanes', String(lane), 'accounts.json');
  const second = existsSync(accounts) && (JSON.parse(readFileSync(accounts, 'utf8')) as string[]).length === 2;
  recordLane(lane, latestOutput(`testers.tester-${lane}`) as { results: Answer[]; summary: string } | null, second, dir);
}
emit({ finished: lanesFinished(lanes, dir) });
