// Runs once the machine is checked (preflight.ts): records the commit the run started on and lays
// out the specification as the document the plan is written into. A specification from a run that
// did not end well is not used. An item keyed by a tracker issue (PDF-123) gives the task key that
// branch names and PR titles carry.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input, item } from 'archon:script';

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
if (usable) writeFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'doc.md'), spec?.document ?? '');
const key = item()?.item.key ?? '';
emit({
  base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  has_spec: usable,
  spec_approved: usable && spec?.approved === true,
  task_key: /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '',
});
