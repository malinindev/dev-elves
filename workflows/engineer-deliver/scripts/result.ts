// What Engineering ends with: published, with or without open remarks, not published with the
// reason, or stopped by the person at the pause.
import { emit } from 'archon:script';
import { exists, read } from '../../.shared/journal.ts';
import { latestOutput } from '../../.shared/outcomes.ts';
import { published } from '../../.shared/pull-requests.ts';
import { remarks } from '../../.shared/remarks.ts';

const journal = exists() ? read() : null;
const prs = published().map(pr => pr.url);
const open = remarks().length;
// Read from the node-outcome listing: a failed step before this one still leaves a result.
const unsynced = (latestOutput('settle')?.failed ?? []) as string[];
const status = journal?.outcome === 'published' ? (open ? 'pr-with-remarks' : 'pr-ready') : journal?.outcome || 'failed';
emit({
  status,
  pr_urls: prs,
  remarks: open,
  reason: prs.length && status.startsWith('pr-') ? '' : journal?.reason || 'The run ended before its pull requests were published.',
  // The person reads the remarks in the pull requests: one they could not be written into is named.
  summary: [String(latestOutput('settle')?.summary ?? ''), unsynced.length ? `The open remarks could not be written into ${unsynced.join('; ')}. They are in remarks.md.` : ''].filter(Boolean).join('\n\n'),
});
