// Reads the last answer of an approval loop. The loop's own output is the draft, not the
// answer, so the decision comes from the engine's node-outcome listing.
// decision: `approve` | `reject` (the loop ran out of rounds) | `stop` | `auto` (the loop did not
// run: approvals are off for this run).
import { emit, input } from 'archon:script';
import { lastOutput } from '../outcomes.ts';

const answer = lastOutput(input('gate'));
emit({
  decision: typeof answer?.decision === 'string' ? answer.decision : 'auto',
  text: typeof answer?.text === 'string' ? answer.text : '',
});
