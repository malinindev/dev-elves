// Keeps the moves a fixer listed (a fix of an earlier commit, for that commit's pull request), for
// the placement that runs before each publish. The fixer's answer is read from the node-outcome
// listing by its step path (`fixer`); a fixer that fails outright fails its loop group instead.
import { emit, input } from 'archon:script';
import { addMoves, type Move, read, write } from '../../.shared/build-state.ts';
import { latestOutput } from '../../.shared/outcomes.ts';

const moves = (latestOutput(input('fixer'))?.moves ?? []) as Move[];
const state = read();
addMoves(state, moves);
write(state);
emit({ kept: moves.length });
