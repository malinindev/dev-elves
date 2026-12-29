// Records the branch and the commit the run started on and lays out the inputs Specification reads from disk:
// the approved brief and, on a revision, the item's current specification. Notes the MCP
// servers the task links to.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { beginOnOwnBranch } from '../../.shared/earlier-run.ts';
import { noteLinked } from '../../.shared/mcp.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
beginOnOwnBranch();
const base = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
noteLinked(`${input('task')}\n${input('brief')}`);

type StageResult = { outcome?: string; brief?: string; document?: string } | null;
const parse = (text: string): StageResult => (text ? (JSON.parse(text) as StageResult) : null);
const usable = (result: StageResult) => result?.outcome === 'continue' || result?.outcome === 'ready';

const brief = parse(input('brief'));
const hasBrief = usable(brief) && Boolean(brief?.brief?.trim());
if (hasBrief) writeFileSync(join(artifacts, 'brief.md'), brief?.brief ?? '');

const previous = parse(input('previous'));
const hasSpec = usable(previous) && Boolean(previous?.document?.trim());
if (hasSpec) writeFileSync(join(artifacts, 'spec.md'), previous?.document ?? '');

emit({ base, has_brief: hasBrief, has_spec: hasSpec });
