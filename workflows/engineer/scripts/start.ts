// Runs once the machine is checked (preflight.ts): records the commit the run started on and lays
// out the specification as the document the plan is written into. A specification from a run that
// did not end well is not used. An item keyed by a tracker issue (PDF-123) gives the task key that
// branch names and PR titles carry. A run that goes on from an earlier one (`--adopt`,
// .shared/take-over.ts) gets that run's plan and journal, and the commit it started on.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { emit, input, item, refuse } from 'archon:script';
import { earlierRun, isTooOld, TOO_OLD } from '../../.shared/earlier-run.ts';
import { takeOver } from '../../.shared/take-over.ts';

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const from = earlierRun();
if (from && isTooOld(from)) refuse(`Run ${basename(from)} ${TOO_OLD}`);
else {
  // Before anything else: until the checkout stands where that run left it, its HEAD is that run's start.
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const taken = from ? takeOver(from, artifacts, usable ? (spec?.document ?? '') : '', Date.now()) : { planned: false, base: '' };
  if (usable && !taken.planned) {
    writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
    // The plan is written into doc.md; its reviewers check it against the specification as it came.
    writeFileSync(join(artifacts, 'specification.md'), spec?.document ?? '');
  }
  const key = item()?.item.key ?? '';
  emit({
    base: taken.base || base,
    planned: taken.planned,
    has_spec: usable,
    spec_approved: usable && spec?.approved === true,
    task_key: /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '',
  });
}
