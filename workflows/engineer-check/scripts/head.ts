// The code a delivery publishes, checked before the push: code a gate of the repository already
// refused is never pushed again (a gate may let a second push of the same commits through), so a
// fix that left the code as the gate refused it ends the delivery unpublished.
import { execFileSync } from 'node:child_process';
import { emit } from 'archon:script';
import { refusalOf } from '../../.shared/refusals.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
emit({ sha: git('rev-parse', 'HEAD'), refused: refusalOf(git('rev-parse', 'HEAD^{tree}')) !== '' });
