// Waits while an Engineering run of this project has the test accounts: from the start of the apps, which seeds the
// data, to the last tester. The checks of /elf-qa go one after another by themselves (start-qa.ts), but Archon does
// not know of testers inside another workflow. An Engineering run that gets to them later does not wait for this check.
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, runId } from 'archon:script';
import { current, type Journal, startsApps } from '../../.shared/journal.ts';
import { paced } from '../../.shared/pace.ts';

const LOOK_MS = paced('EW_POLL_MS', 30_000);
/** Under the step's own limit. */
const LONGEST_MS = paced('EW_WAIT_MS', 2 * 60 * 60_000);

type Run = { id: string; workflow_name: string; codebase_id: string };
/** What a command of Archon prints; `none`: what it says when there is no such thing. Throws when it fails otherwise. */
function read<T>(args: string[], none?: string): T | null {
  const { status, stdout, stderr } = spawnSync('archon', ['workflow', ...args], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  if (status === 0) return JSON.parse(stdout) as T;
  if (none && stderr.includes(none)) return null;
  throw new Error(`\`archon workflow ${args.join(' ')}\` failed: ${stderr.trim().slice(-500)}`);
}

function hasAccounts({ id }: Run): boolean {
  // A run that has no plan yet has no journal.
  const earlier = read<Journal>(['artifacts', id, 'journal.json'], 'Artifact not found');
  const journal = earlier && current(earlier, '');
  return Boolean(journal && (startsApps(journal) || (journal.step?.kind === 'validate' && journal.step.scenarios?.length)));
}

/** The Engineering run that has the accounts now; '' when none has. */
function holder(): string {
  const runs = read<{ runs: Run[] }>(['status', '--all', '--json'])?.runs ?? [];
  const project = runs.find(run => run.id === runId())?.codebase_id;
  return runs.filter(run => run.codebase_id === project && /(^|:)engineer$/.test(run.workflow_name)).find(hasAccounts)?.id ?? '';
}

let [other, trouble] = ['', ''];
/** Whether nobody has the accounts. A look that failed does not say so. */
function free(): boolean {
  try {
    const now = holder();
    if (now && !other) appendFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'progress.md'), `Waits for the testers of run ${now}, who have the same test accounts.\n`);
    [other, trouble] = [now, ''];
    return !now;
  } catch (error) {
    trouble = (error as Error).message;
    console.error(`Warning, not an error: looks again: ${trouble}`);
    return false;
  }
}

const until = Date.now() + LONGEST_MS;
let isFree = free();
while (!isFree && Date.now() < until) {
  Bun.sleepSync(LOOK_MS);
  isFree = free();
}
const why = trouble ? `Whether another run has the test accounts could not be found out: ${trouble}` : `The testers of run ${other}, who have the same test accounts, were still at work after two hours.`;
emit({ free: isFree, reason: isFree ? '' : why });
