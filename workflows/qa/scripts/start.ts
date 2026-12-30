// Gathers what the scenarios of a pull request are written from: the task and the scenarios of the
// Engineering run that made it, when that run's files are still on this machine, with the files its
// testers had, and what QA has here. With `again`, an earlier run of this workflow is the source, and
// nothing is written: the checks that failed in it are taken as they were, or, when none did, those nobody
// could do.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { emit, input, refuse } from 'archon:script';
import { current, type Journal, keyOf } from '../../.shared/journal.ts';
import type { Published } from '../../.shared/pull-requests.ts';
import { configuredApps, qaUsers, QA_DIR } from '../../.shared/qa-app.ts';
import { fixtureFiles, madeFiles } from '../../.shared/qa-env.ts';
import { readResults } from '../../.shared/qa-lanes.ts';
import { allowedDevices, CHECKS, EARLIER_SCENARIOS, readScenarios, type Scenario, writeScenarios } from '../../.shared/scenarios.ts';

/** The pull request, in QA's folder, for a later run that checks it again. */
const CHECKED = 'pull-request.json';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const runs = dirname(artifacts);
const pr = input('pr');
const load = <T>(file: string, empty: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : empty);

/** The Engineering run that published this pull request last, by its files, which Archon keeps for 14 days. */
function engineeringRun(): string {
  const published = (run: string) => load<Published[]>(join(runs, run, 'ship', 'prs.json'), []).some(each => each.url === pr);
  const at = (run: string) => statSync(join(runs, run, 'journal.json'), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return readdirSync(runs).filter(published).sort((a, b) => at(b) - at(a))[0] ?? '';
}

/** The plan's scenarios this pull request can show: in a stack, those of its own part. The code of the pull requests above is not in it. */
function scenariosOf(run: string): Scenario[] {
  const journal = load<Journal | null>(join(runs, run, 'journal.json'), null);
  const at = load<Published[]>(join(runs, run, 'ship', 'prs.json'), []).findIndex(each => each.url === pr);
  const units = (journal ? current(journal, join(runs, run)).prs : []).map(each => each.units.map(unit => unit.id));
  const above = units.slice(at + 1).flat();
  return readScenarios(join(runs, run, 'qa')).filter(s => !s.units.length || (s.units.some(id => units[at]?.includes(id)) && !s.units.some(id => above.includes(id))));
}

/** The task that run was given; '' when Archon does not say. */
function taskOf(run: string): string {
  const { status, stdout } = spawnSync('archon', ['workflow', 'get', run, '--json'], { encoding: 'utf8', maxBuffer: 1024 * 1024 * 1024 });
  return status === 0 ? ((JSON.parse(stdout) as { metadata?: { inputs?: { task?: string } } }).metadata?.inputs?.task ?? '') : '';
}

/** Copies the files the testers of an earlier run had, and the pictures of the original. */
function takeFiles(run: string) {
  for (const name of ['made', 'originals']) {
    const from = join(runs, run, 'qa', name);
    if (existsSync(from)) cpSync(from, join(QA_DIR(), name), { recursive: true });
  }
}

const listed = (s: Scenario) =>
  [`## ${s.id}: ${s.title}`, `Devices: ${s.devices.join(', ')}. Files it adds: ${s.needs.join(', ') || 'none'}.`, s.steps, ...s.files.map(f => `Its own file \`${f.name}\` holds:\n\n${f.content}`)].join('\n\n');
/** How the plan settled contradictions. The testers are told that it stands over a scenario's words, so it is for the writer alone: what the user asked for since stands over it. */
function decisionsOf(run: string): string {
  const file = join(runs, run, 'qa', 'decisions.md');
  return existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
}

/** What the writer has to know of the tester's side. */
function means() {
  const apps = configuredApps({ apps: input('qa_apps'), command: '', ready_path: '', seed: '', base: '', login: '', users: '' });
  const users = qaUsers(input('qa_users'));
  const signedIn = Boolean(input('qa_login_test').trim());
  return {
    devices: input('qa_devices'),
    apps: typeof apps === 'string' ? '' : apps.map(app => app.name).join(', '),
    users: !signedIn ? 'a guest, not signed in' : typeof users !== 'string' && users[0]?.length === 2 ? 'signed in; a second user, signed in too, has a browser of their own' : 'signed in; there is no second user',
    files: [...fixtureFiles(input('qa_fixtures')).files.map(file => relative(process.cwd(), file)), ...madeFiles()].map(name => `- ${name}`).join('\n'),
  };
}

/** Lays out what `run` saw fail, or left unchecked; returns those checks, `<scenario ID>@<device>`, or why there are none. */
function repeat(run: string): { checks: string[] } | { wrong: string } {
  const from = join(runs, run, 'qa');
  const scenarios = readScenarios(from);
  if (!scenarios.length) return { wrong: `Run ${run} left no scenarios on this machine, so they cannot be checked again: start without it.` };
  if (load<{ pr?: string }>(join(from, CHECKED), {}).pr !== pr) return { wrong: `Run ${run} did not check this pull request.` };
  const results = readResults(join(from, 'results.json'));
  // What that run was for: a repeated check may take one device of a scenario alone. Cut off before that was written down, it was for all.
  const asked = load<string[]>(join(from, CHECKS), scenarios.flatMap(s => allowedDevices(s.devices, input('qa_devices')).map(device => keyOf({ id: s.id, device }))));
  const has = (status: string) => (check: string) => results.some(r => keyOf(r) === check && r.status === status);
  const failed = asked.filter(has('fail'));
  const checks = failed.length ? failed : asked.filter(check => !has('pass')(check));
  if (!checks.length) return { wrong: `Every scenario of run ${run} works: there is nothing to check again.` };
  takeFiles(run);
  writeScenarios(scenarios.filter(s => checks.some(check => check.startsWith(`${s.id}@`))));
  return { checks };
}

if (import.meta.main) {
  mkdirSync(QA_DIR(), { recursive: true });
  writeFileSync(join(QA_DIR(), CHECKED), JSON.stringify({ pr, commit: input('commit') }));
  const nothing = { problem: '', write: false, again: '', task: '', earlier: '', decisions: '', devices: '', apps: '', users: '', files: '' };
  const again = input('again').trim() ? repeat(basename(input('again').trim())) : null;
  if (again && 'wrong' in again) refuse(again.wrong);
  else if (!input('qa_start_command').trim() && !input('qa_apps').trim()) {
    emit({ ...nothing, problem: 'The settings do not say how to start the app (qa_start_command, or qa_apps for several apps): /elf-setup-repo finds it.' });
  } else if (again) emit({ ...nothing, again: again.checks.join(',') });
  else {
    const run = engineeringRun();
    const earlier = run ? scenariosOf(run) : [];
    if (run) takeFiles(run);
    writeScenarios(earlier, EARLIER_SCENARIOS());
    emit({ ...nothing, write: true, task: run ? taskOf(run) : '', earlier: earlier.map(listed).join('\n\n'), decisions: run ? decisionsOf(run) : '', ...means() });
  }
}
