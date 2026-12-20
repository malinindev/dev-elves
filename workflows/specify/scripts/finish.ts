// Specification's result: the approved document, frozen in the run's result so Engineering and
// later runs on the item read exactly this version (`result_of: specify`).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { lastOutput } from '../../.shared/outcomes.ts';

// The run's time and cost go with its result; by step in timing.md.
const timing = JSON.parse(input('timing') || 'null') as { total: string } | null;
const finish = <T extends { summary: string }>(result: T) =>
  emit({ ...result, summary: timing?.total ? `${result.summary}\nTime, tokens and cost: ${timing.total}; by step in timing.md.`.trim() : result.summary });

const specPath = join(process.env.ARTIFACTS_DIR ?? '', 'spec.md');
const document = existsSync(specPath) ? readFileSync(specPath, 'utf8') : '';
const finalized = lastOutput('finalize');
// The writer's notes on how the specification was made reach the person with the result.
const notes = typeof finalized?.notes === 'string' && finalized.notes.trim() ? `\n\nNotes from the writer: ${finalized.notes.trim()}` : '';
const decision = input('decision');

if (input('enough') !== 'true') {
  finish({ outcome: 'needs-brief', document: '', approved: false, summary: `Needs Discovery first: ${input('missing')}` });
} else if (decision === 'stop') {
  finish({ outcome: 'stopped', document, approved: false, summary: `Stopped by a person. ${input('text')}`.trim() });
} else if (decision === 'reject') {
  // The approval loop ran out of rounds on a request for changes: nobody approved this version.
  finish({ outcome: 'stopped', document, approved: false, summary: `Not approved; the last answer asked for changes: ${input('text')}` });
} else if (!document.trim()) {
  refuse('the specification was not written to $ARTIFACTS_DIR/spec.md');
} else {
  finish({
    outcome: input('target') === 'engineer' ? 'continue' : 'ready',
    document,
    approved: decision === 'approve',
    summary: `${typeof finalized?.summary === 'string' ? finalized.summary : ''}${notes}`,
  });
}
