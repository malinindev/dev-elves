// Builds the loop's state from the approved plan's units. A resumed run keeps its state. Notes the
// commit this run's build starts on: a continued run that changed nothing is not simplified again.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { exists, head, read, type Unit, unitStart, write } from '../../.shared/build-state.ts';

mkdirSync(join(process.env.ARTIFACTS_DIR ?? '', 'build'), { recursive: true });
writeFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'build', 'started-on'), head());

if (!exists()) {
  const units = JSON.parse(readFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'plan', 'units.json'), 'utf8')) as Unit[];
  write({
    units: units.map(u => ({ ...unitStart(), id: u.id, title: u.title, depends_on: u.depends_on, status: 'pending' })),
    blocked: '',
    token: '',
    applied: [],
    carried: [],
  });
}
emit({ units: read().units.length });
