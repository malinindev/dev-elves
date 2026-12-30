// Fixes what this run checks before any tester starts: what the writer wrote, the scenarios of the plan it
// changed under their own IDs, then those of the plan it kept, word for word; or, of a run that checks again,
// what `start` laid out. The person who waits gets a line for each (progress.md).
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { keyOf } from '../../.shared/journal.ts';
import { QA_DIR } from '../../.shared/qa-app.ts';
import { allowedDevices, CHECKS, EARLIER_SCENARIOS, readScenarios, type Scenario, VIDEOS, writeScenarios } from '../../.shared/scenarios.ts';

type Written = {
  keep: string[];
  scenarios: { changes: string; title: string; devices: string[]; steps: string; needs: string[]; files: { name: string; content: string }[]; record: boolean }[];
  nothing_to_see: string;
};
/** New scenarios, at most: the check is of one pull request, not of the app. */
const NEW = 3;

const text = input('written');
const written = (text && text !== 'null' ? JSON.parse(text) : null) as Written | null;

type Decided = { scenario: Scenario; from: 'new' | 'changed' | 'from the plan' };

/** The scenarios to check, in the writer's order: it knows which one the user asked about, and which spoils the data. */
function decide({ keep, scenarios }: Written): Decided[] {
  const earlier = readScenarios(EARLIER_SCENARIOS());
  const taken = new Set(earlier.map(s => s.id));
  const changed = new Set<string>();
  /** The next ID no scenario has. */
  const free = (n = 1): string => (taken.has(`QA${n}`) ? free(n + 1) : `QA${n}`);
  const own = scenarios.flatMap(({ changes, record, files, ...text }): Decided[] => {
    const old = changed.has(changes) ? undefined : earlier.find(s => s.id === changes);
    if (!old && taken.size - earlier.length === NEW) return [];
    const id = old?.id ?? free();
    (old ? changed : taken).add(id);
    // The writer names a file of the plan's scenario without giving it again.
    const left = old?.files.filter(f => text.needs.includes(f.name) && !files.some(each => each.name === f.name)) ?? [];
    return [{ from: old ? 'changed' : 'new', scenario: { criterion: '', units: [], place: 0, ...old, ...text, id, title: text.title.replace(/\s+/g, ' ').trim(), files: [...files, ...left], main: record } }];
  });
  const all = [...own, ...earlier.filter(s => keep.includes(s.id) && !changed.has(s.id)).map((scenario): Decided => ({ scenario, from: 'from the plan' }))];
  const filmed = all.filter(each => each.scenario.main).slice(0, VIDEOS);
  return all.map(each => ({ ...each, scenario: { ...each.scenario, main: filmed.includes(each), place: filmed.indexOf(each) + 1 } }));
}

const tell = (lines: string[]) => lines.length && appendFileSync(join(process.env.ARTIFACTS_DIR ?? '', 'progress.md'), `${lines.join('\n')}\n`);

/** Lays the checks down, for a later run that makes them again. */
function check(checks: string[], reason = '') {
  writeFileSync(join(QA_DIR(), CHECKS), JSON.stringify(checks));
  emit({ checks: checks.join(','), reason });
}

if (import.meta.main) {
  if (input('problem')) emit({ checks: '', reason: input('problem') });
  else if (input('again')) {
    tell(readScenarios().map(s => `Scenario: ${s.title} (again)`));
    check(input('again').split(','));
  } else {
    const decided = written ? decide(written) : [];
    writeScenarios(decided.map(each => each.scenario));
    tell(decided.map(({ scenario, from }) => `Scenario: ${scenario.title} (${from})`));
    check(
      decided.flatMap(({ scenario: { id, devices } }) => allowedDevices(devices, input('qa_devices')).map(device => keyOf({ id, device }))),
      decided.length ? '' : `No scenario was written. ${written?.nothing_to_see.trim() || 'The writer gave no reason.'}`,
    );
  }
}
