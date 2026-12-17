// The build loop's final state.
import { emit } from 'archon:script';
import { read, summary } from '../../.shared/build-state.ts';

emit(summary(read()));
