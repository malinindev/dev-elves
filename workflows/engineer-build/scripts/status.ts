// The build loop's final state, and whether this run's build changed the code: a continued run
// whose reopened unit changed nothing is not simplified again.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';
import { head, read, summary } from '../../.shared/build-state.ts';

const started = join(process.env.ARTIFACTS_DIR ?? '', 'build', 'started-on');
emit({ ...summary(read()), changed: !existsSync(started) || readFileSync(started, 'utf8').trim() !== head() });
