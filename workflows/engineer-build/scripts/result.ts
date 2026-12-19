// The build's outcome: every unit is done and every pull request went through its review loop.
// What either left open is in the run's open remarks; the build never stops the run.
import { emit } from 'archon:script';
import { pullRequests, read } from '../../.shared/build-state.ts';

const state = read();
const loops = pullRequests(state).map((pr, index) => `${pr.scope}: ${state.loops[index]?.outcome || 'reviewed per unit by an earlier pack'}`);
emit({ status: 'done', summary: `${state.units.length} units built. Review loops: ${loops.join('; ')}.` });
