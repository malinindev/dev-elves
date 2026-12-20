// The final check's outcome: published (ready, or with open remarks for the person who reviews
// the pull requests), not published when a gate of the repository kept refusing the push, or
// failed when delivery could not publish for another reason.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { latestOutput } from '../../.shared/outcomes.ts';
import { remarks } from '../../.shared/remarks.ts';

type State = { outcome: 'published' | 'not-published' | 'failed'; reason: string; pr_urls: string[] };
const file = join(process.env.ARTIFACTS_DIR ?? '', 'check', 'state.json');
const state: State = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { outcome: 'failed', reason: '', pr_urls: [] };
// Read from the node-outcome listing: a failed report or remark sync still leaves a result.
const unsynced = (latestOutput('open-remarks')?.failed ?? []) as string[];
const open = remarks().length;
const published = state.outcome === 'published';
emit({
  status: !published ? state.outcome : open ? 'pr-with-remarks' : 'pr-ready',
  pr_urls: state.pr_urls,
  remarks: open,
  reason: published ? '' : state.reason || 'The final check ended without delivering the change.',
  // The person reads the remarks in the pull requests: one they could not be written into is named.
  summary: [String(latestOutput('report')?.summary ?? ''), unsynced.length ? `The open remarks could not be written into ${unsynced.join('; ')}. They are in remarks.md.` : ''].filter(Boolean).join('\n\n'),
});
