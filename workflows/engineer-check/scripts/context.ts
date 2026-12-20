// Whether the plan has browser scenarios, for blind QA. Also counts the open remarks from before
// validation: a run that adopts this one keeps only those, as it validates and delivers again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { remarks } from '../../.shared/remarks.ts';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const before = join(artifacts, 'check', 'remarks-before');
mkdirSync(join(artifacts, 'check'), { recursive: true });
if (!existsSync(before)) writeFileSync(before, String(remarks().length));
const scenarios = join(artifacts, 'qa', 'scenarios.json');
emit({ ui: existsSync(scenarios) && (JSON.parse(readFileSync(scenarios, 'utf8')) as unknown[]).length > 0 });
