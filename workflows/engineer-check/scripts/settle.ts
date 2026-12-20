// After the fixes of what validation found: what they left unsettled is an open remark (the
// scenarios whose recorded tests still fail, the findings the fixer could not fix), and the
// review of their commits starts where they started, when they made any.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { head } from '../../.shared/build-state.ts';
import { FAILING_FILE, type Recorded } from '../../.shared/qa-replay.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';

type Fixed = { status: string; summary: string; unfixed: string[] } | null;
const last = join(process.env.ARTIFACTS_DIR ?? '', 'check', 'fix-last.json');
const fixed: Fixed = existsSync(last) ? JSON.parse(readFileSync(last, 'utf8')) : null;
const failing = existsSync(FAILING_FILE()) ? (JSON.parse(readFileSync(FAILING_FILE(), 'utf8')) as Recorded[]) : [];
addRemarks(WHOLE, [
  ...failing.map(r => `Blind QA: scenario ${r.id} still fails on ${r.device} after the fixes; its recorded test is qa/${r.test} in the run's artifacts. What the tester saw: ${r.observed}`),
  ...(fixed?.unfixed ?? []).map(f => `Not fixed after validation: ${f}`),
  ...(fixed && fixed.status !== 'complete' ? [`The fix of what validation found ended ${fixed.status}: ${fixed.summary}`] : []),
]);
const start = input('start');
emit({ changed: head() !== start, start });
