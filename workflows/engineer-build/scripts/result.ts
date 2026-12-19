// The build's outcome. A build that ends unblocked hands on simplified code: a continued run whose
// code is still that does not simplify it again.
import { emit, input } from 'archon:script';
import { markSimplified } from '../../.shared/simplified.ts';

const blocked = input('blocked');
if (!blocked) markSimplified(process.env.ARTIFACTS_DIR ?? '');
emit({ status: blocked ? 'blocked' : 'done', reason: blocked });
