// For a run that goes on from an earlier one (`--adopt`), the research that run did, saved in
// research.json. An earlier run from before the file existed was always a planned feature: its
// classification falls back to a large UI change, so blind QA still runs.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const file = join(process.env.ARTIFACTS_DIR ?? '', 'research.json');
const fallback = {
  kind: 'feature', size: 'large', ui: true, enough: true, missing: '',
  summary: 'Continued from an earlier run whose research classification was not saved: treated as a large UI change.',
};
const adopted = input('adopted') === 'true';
const saved = adopted && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : fallback;
emit({ ...saved, adopted });
