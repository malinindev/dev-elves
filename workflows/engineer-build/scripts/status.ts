// The build loop's final state, and whether its code still needs simplifying: a continued run keeps
// code that an earlier build simplified or the final checks judged, when it is still that code.
import { emit } from 'archon:script';
import { read, summary } from '../../.shared/build-state.ts';
import { isSimplified } from '../../.shared/simplified.ts';

emit({ ...summary(read()), changed: !isSimplified(process.env.ARTIFACTS_DIR ?? '') });
