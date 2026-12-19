// Picks the unit this iteration works on: the first pending one whose dependencies are done, from
// the lowest slice of a stack first.
import { emit, input } from 'archon:script';
import { endsPullRequest, head, MAX_CONSULTS, nextUnit, read, write } from '../../.shared/build-state.ts';

const state = read();
const unit = state.blocked ? undefined : nextUnit(state);
const waiting = state.units.filter(u => u.status === 'pending');
if (!unit && !state.blocked && waiting.length > 0) {
  // Pending units none of which can start: their dependencies form a cycle or are blocked.
  state.blocked = `No unit can start: ${waiting.map(u => `${u.id} waits for ${u.depends_on.join(', ')}`).join('; ')}`;
  write(state);
}
if (!unit) {
  emit({ finished: true, unit: '', title: '', mode: 'implement', round: 0, start: '', since: '', findings: '', review: '', serious: '[]', guidance: '', can_consult: false, integration: '' });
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
    // Empty until a review completed: the next review is then a full one, else a check of the fix.
    since: unit.reviewed_sha ?? '',
    // Everything the fix works from: failed checks and the open review findings.
    findings: [unit.findings, unit.review && `Review findings to fix: ${unit.review}`].filter(Boolean).join('\n\n'),
    review: unit.review,
    serious: JSON.stringify(unit.serious ?? []),
    guidance: unit.guidance,
    // Whether an independent decision is left for the unit, should its implementer get stuck.
    can_consult: unit.consults < MAX_CONSULTS,
    // The checks of the whole task, which the unit also passes when it ends a pull request of a
    // stack: each pull request is checked as CI will check it, before the next one builds on it.
    integration: endsPullRequest(state, unit) ? input('integration_command').trim() : '',
  });
}
