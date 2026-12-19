// The final check's outcome: published (ready, or with open remarks for the person who reviews
// the pull requests), not published when a gate of the repository kept refusing the push, or
// failed when delivery could not publish for another reason.
import { emit, input } from 'archon:script';
import { readCheck } from '../../.shared/check-state.ts';
import { remarks } from '../../.shared/remarks.ts';

const state = readCheck();
const unsynced = JSON.parse(input('unsynced') || '[]') as string[];
const open = remarks().length;
const published = state.outcome === 'published';
const unpublished = state.outcome === 'not-published' ? 'not-published' : 'failed';
emit({
  status: !published ? unpublished : open ? 'pr-with-remarks' : 'pr-ready',
  pr_urls: state.pr_urls,
  remarks: open,
  reason: published ? '' : state.reason || 'The final check ended without delivering the change.',
  // The person reads the remarks in the pull requests: one they could not be written into is named.
  summary: [input('summary'), unsynced.length ? `The open remarks could not be written into ${unsynced.join('; ')}. They are in remarks.md.` : ''].filter(Boolean).join('\n\n'),
});
