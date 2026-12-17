// Picks the unit this iteration works on: the first pending one whose dependencies are done.
import { emit } from 'archon:script';
import { head, nextUnit, read, write } from '../../.shared/build-state.ts';

const state = read();
const unit = state.blocked ? undefined : nextUnit(state);
const waiting = state.units.filter(u => u.status === 'pending');
if (!unit && !state.blocked && waiting.length > 0) {
  // Pending units none of which can start: their dependencies form a cycle or are blocked.
  state.blocked = `No unit can start: ${waiting.map(u => `${u.id} waits for ${u.depends_on.join(', ')}`).join('; ')}`;
  write(state);
}
if (!unit) {
  emit({ finished: true, unit: '', title: '', mode: 'implement', round: 0, start: '', findings: '', guidance: '' });
} else {
  if (!unit.start_sha) unit.start_sha = head();
  if (!state.token || state.applied.includes(state.token)) state.token = `${unit.id}-${Date.now()}`;
  write(state);
  emit({
    finished: false,
    unit: unit.id,
    title: unit.title,
    mode: unit.mode,
    round: unit.rounds + unit.checks + 1,
    start: unit.start_sha,
    findings: unit.findings,
    guidance: unit.guidance,
  });
}
