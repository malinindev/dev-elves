// The message a person reads at an approval: what is ready, what changed since the version they
// saw (on a revision), the writer's summary, and only when there are any, the open question and
// notes on how the document was made.
import { emit, input } from 'archon:script';

const lines = [input('ready'), input('changes').trim(), input('summary').trim()];
if (input('question').trim()) lines.push(`Question for you: ${input('question').trim()}`);
if (input('notes').trim()) lines.push(`Notes from the writer: ${input('notes').trim()}`);
emit({ text: lines.filter(Boolean).join('\n\n') });
