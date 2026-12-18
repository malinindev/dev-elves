// Discovery's result: the brief, frozen in the run's result so later stages and later runs on
// the item read exactly this version (`result_of: discovery`).
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { lastOutput } from '../../.shared/outcomes.ts';

const briefPath = join(process.env.ARTIFACTS_DIR ?? '', 'brief.md');
const brief = existsSync(briefPath) ? readFileSync(briefPath, 'utf8') : '';
const draft = lastOutput('draft');
// The writer's notes on how the brief was made reach the person with the result, not the brief.
const notes = typeof draft?.notes === 'string' && draft.notes.trim() ? `\n\nNotes from the writer: ${draft.notes.trim()}` : '';
const summary = `${typeof draft?.summary === 'string' ? draft.summary : ''}${notes}`;

if (input('decision') === 'stop') {
  emit({ outcome: 'stopped', brief, summary: `Stopped by a person. ${input('text')}`.trim() });
} else if (input('decision') === 'reject') {
  // The approval loop ran out of rounds on a request for changes: nobody approved this version.
  emit({ outcome: 'stopped', brief, summary: `Not approved; the last answer asked for changes: ${input('text')}` });
} else if (!brief.trim()) {
  refuse('the brief was not written to $ARTIFACTS_DIR/brief.md');
} else {
  emit({ outcome: input('target') === 'discovery' ? 'ready' : 'continue', brief, summary });
}
