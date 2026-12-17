// Records the commit the run started on and lays out the inputs Specification reads from disk:
// the approved brief and, on a revision, the item's current specification.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
writeFileSync(join(artifacts, 'base-commit'), execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }));

type StageResult = { outcome?: string; brief?: string; document?: string } | null;
const parse = (text: string): StageResult => (text ? (JSON.parse(text) as StageResult) : null);
const usable = (result: StageResult) => result?.outcome === 'continue' || result?.outcome === 'ready';

const brief = parse(input('brief'));
const hasBrief = usable(brief) && Boolean(brief?.brief?.trim());
if (hasBrief) writeFileSync(join(artifacts, 'brief.md'), brief?.brief ?? '');

const previous = parse(input('previous'));
const hasSpec = usable(previous) && Boolean(previous?.document?.trim());
if (hasSpec) writeFileSync(join(artifacts, 'spec.md'), previous?.document ?? '');

emit({ has_brief: hasBrief, has_spec: hasSpec });
