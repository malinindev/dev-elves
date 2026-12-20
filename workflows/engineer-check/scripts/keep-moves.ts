// Keeps the moves a fix of the review findings listed, for the placement after the loop.
import { emit, input } from 'archon:script';
import { addMoves, read, write } from '../../.shared/build-state.ts';

const fixed = JSON.parse(input('fixed') || 'null') as { moves?: { commit: string; into: string }[] } | null;
const state = read();
addMoves(state, fixed?.moves ?? []);
write(state);
emit({ kept: fixed?.moves?.length ?? 0 });
