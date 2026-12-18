// Builds the loop's state from the approved plan's units. A resumed run keeps its state.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { exists, read, type Unit, write } from '../../.shared/build-state.ts';

if (!exists()) {
  const units = JSON.parse(readFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'plan', 'units.json'), 'utf8')) as Unit[];
  write({
    units: units.map(u => ({
      id: u.id, title: u.title, depends_on: u.depends_on, status: 'pending', start_sha: null,
      rounds: 0, checks: 0, consults: 0, mode: 'implement', findings: '', guidance: '',
      reviewed_sha: null, review: '', serious: [],
    })),
    blocked: '',
    token: '',
    applied: [],
  });
}
emit({ units: read().units.length });
