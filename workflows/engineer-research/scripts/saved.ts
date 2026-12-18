// For a run that goes on from an earlier one (`--adopt`), the research that run saved in
// research.json. An earlier run from before the file existed saved none: the research runs again.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const file = join(process.env.ARTIFACTS_DIR ?? '', 'research.json');
const adopted = input('adopted') === 'true';
const reuse = adopted && existsSync(file);
emit({ adopted, reuse, research: reuse ? readFileSync(file, 'utf8') : '' });
