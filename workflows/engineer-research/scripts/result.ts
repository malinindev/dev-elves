// The research of this run, or the one saved by the run it goes on from, saved in research.json so
// that a later run can go on from this one. A run that goes on from an approved plan had enough
// input to plan.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Research = { kind: string; size: string; ui: boolean; enough: boolean; missing: string; summary: string };
const saved = JSON.parse(input('saved')) as { adopted: boolean; reuse: boolean; research: string };
const research = JSON.parse(saved.reuse ? saved.research : input('found')) as Research;
const classification = saved.adopted ? { ...research, enough: true, missing: '' } : research;
writeFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'research.json'), JSON.stringify(classification, null, 2));
emit({ ...classification, adopted: saved.adopted });
