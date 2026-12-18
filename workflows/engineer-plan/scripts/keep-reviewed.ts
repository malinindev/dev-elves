// Keeps the plan as it was before the fix of this round, once: a resumed round must not replace
// it with the already fixed plan, or the check would see an empty diff.
import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const document = join(artifacts, 'doc.md');
const kept = join(artifacts, 'plan', `before-fix-${input('round')}.md`);
mkdirSync(join(artifacts, 'plan'), { recursive: true });
if (!existsSync(kept)) copyFileSync(document, kept);
emit({ diff: `\`git diff --no-index '${kept}' '${document}'\`` });
