// Waits for the background review: the author has nothing else to write now. `pick` takes the result.
import { emit } from 'archon:script';
import { read } from '../../.shared/journal.ts';
import { paced } from '../../.shared/pace.ts';
import { reviewState } from '../../.shared/review-job.ts';

const { job } = read();
while (job && reviewState(job).state === 'running') await Bun.sleep(paced('EW_POLL_MS', 15_000));
emit({ over: true });
