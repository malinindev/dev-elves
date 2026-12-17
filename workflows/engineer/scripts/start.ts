// Records the commit the run started on and lays out the specification as the document the plan
// is written into. A specification from a run that did not end well is not used.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const base = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
writeFileSync(join(artifacts, 'base-commit'), base);

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
if (usable) writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');

emit({ base, has_spec: usable, spec_approved: usable && spec?.approved === true });
