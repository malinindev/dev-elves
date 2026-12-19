// The final check's outcome: published (ready, or with open remarks for the person who reviews
// the pull requests), or failed when delivery could not publish.
import { emit, input } from 'archon:script';
import { readCheck } from '../../.shared/check-state.ts';
import { remarks } from '../../.shared/remarks.ts';

const state = readCheck();
const open = remarks().length;
const published = state.outcome === 'published';
emit({
  status: !published ? 'failed' : open ? 'pr-with-remarks' : 'pr-ready',
  pr_urls: state.pr_urls,
  remarks: open,
  reason: published ? '' : state.reason || 'The final check ended without delivering the change.',
  summary: input('summary'),
});
