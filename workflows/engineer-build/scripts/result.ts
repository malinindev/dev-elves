// The build's outcome. A build that ends unblocked hands on simplified code, marked in the build
// folder: a continued run whose build changes nothing does not simplify it again.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const blocked = input('blocked');
if (!blocked) writeFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'build', 'simplified'), '');
emit({ status: blocked ? 'blocked' : 'done', reason: blocked });
