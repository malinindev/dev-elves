// The research of this run, or of the run it goes on from, saved in research.json so that a
// later run can go on from this one.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const found = input('found');
const research = found && found !== 'null' ? { ...JSON.parse(found), adopted: false } : JSON.parse(input('saved'));
const { adopted, ...classification } = research;
writeFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'research.json'), JSON.stringify(classification, null, 2));
emit({ ...classification, adopted });
