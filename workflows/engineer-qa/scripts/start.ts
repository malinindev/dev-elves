// Gets everything ready for the testers of blind QA: the project's apps, which may have been started
// while the code was reviewed, the sign-in of the test accounts, the files the scenarios need, and
// the lanes, one per line of qa_users, with the checks dealt out to them. A tester has a browser
// and nothing else: it cannot read the code, and no secret of qa_login_test reaches it. A start
// that fails is a QA result, not a node failure: what is missing on this machine or in its
// environment is said, never blamed on the change.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { emit, input } from 'archon:script';
import { laneCount, laneDir, loginProblem, MADE_DIR, MISSING_FILES, QA_DIR, qaUsers, readyApps, SCENARIO_FILES, stopApp } from '../../.shared/qa-app.ts';
import { playwrightDir, signInProblem } from '../../.shared/qa-browser.ts';
import { cutOff, planLanes, startWave } from '../../.shared/qa-lanes.ts';
import { fixtureFiles, madeFiles, missingFiles, ownFolder, resetQaFiles, stageFixtures } from '../../.shared/qa-env.ts';

// The step's own limit, under Archon's 30 minutes for it: room to stop the apps and say why.
const DEADLINE = Date.now() + 25 * 60_000;
const dir = QA_DIR();

/**
 * Writes the text files the scenarios add, exactly as the plan gives them, to
 * `<files>/scenarios/<ID>/<name>`; returns their paths, and a line for each one left out: a name
 * that is a path rather than a file name, or a scenario's second file of the same name.
 */
function stageScenarioFiles(files: string): string[] {
  const listed = join(process.env.ARTIFACTS_DIR ?? '', SCENARIO_FILES);
  if (!existsSync(listed)) return [];
  const written = new Set<string>();
  return (JSON.parse(readFileSync(listed, 'utf8')) as { scenario: string; name: string; content: string }[]).map(f => {
    const file = join(files, ownFolder(f.scenario), f.name);
    if (!f.name || f.name === '.' || f.name === '..' || /[/\\\0]/.test(f.name)) return `(left out: "${f.name}" of ${f.scenario}, which is not a file name)`;
    if (written.has(file)) return `(left out: a second "${f.name}" of ${f.scenario})`;
    written.add(file);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, f.content);
    return file;
  });
}

/** Copies the files that came with the task or that the author made; a tester may change its copy, never the file. */
function stageMade(files: string): string[] {
  return madeFiles().map(name => {
    cpSync(join(MADE_DIR(), name), join(files, 'made', name));
    return join(files, 'made', name);
  });
}

/** The plan's scenarios; before 0.22.0 they did not say which files they need, and a run may go on from those. */
function planned(): { id: string; main: boolean; needs?: string[] }[] {
  const plan = join(dir, 'scenarios.json');
  return existsSync(plan) ? JSON.parse(readFileSync(plan, 'utf8')) : [];
}

/** Notes which files the scenarios `ids` need and QA does not have, for the report; returns a line for the testers of each. */
function noteMissing(ids: string[], given: string[]): string[] {
  const file = join(process.env.ARTIFACTS_DIR ?? '', MISSING_FILES);
  const noted: Record<string, string[]> = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  for (const id of ids) noted[id] = missingFiles(id, planned().find(s => s.id === id)?.needs ?? [], given);
  writeFileSync(file, JSON.stringify(noted, null, 2));
  return ids.flatMap(id => (noted[id] ?? []).map(name => `(missing: "${name}" of ${id})`));
}

/** The checks asked for, `<ID>@<device>`: the pack's journal gives them. */
function checks() {
  const main = new Set(planned().filter(s => s.main).map(s => s.id));
  return input('checks').split(',').filter(Boolean).map(key => {
    const [id, device] = [key.slice(0, key.lastIndexOf('@')), key.slice(key.lastIndexOf('@') + 1)];
    return { id, device, main: main.has(id) };
  });
}

async function start() {
  const asked = checks();
  const scenarios = existsSync(join(dir, 'scenarios.md')) ? readFileSync(join(dir, 'scenarios.md'), 'utf8').trim() : '';
  const fail = (problem: string, error: string) => emit({ apps: '', login: '', users: '', fixtures: '', decisions: '', lanes: 0, problem, error });
  if (!scenarios || !asked.length) return fail('no-scenarios', '');
  if (!playwrightDir()) return fail('tool-missing', 'playwright-mcp, the testers\' browser, is not installed on this machine: run toolchain/setup.sh');
  const login = input('login_test');
  const unread = loginProblem(login);
  if (unread) return fail('environment', unread);
  const users = qaUsers(input('users'));
  if (typeof users === 'string') return fail('not-configured', users);
  const fixtures = fixtureFiles(input('fixtures'));
  if (fixtures.problems.length) return fail('environment', `qa_fixtures: ${fixtures.problems.join(' ')}`);
  let staged: string[];
  let given: string[];
  try {
    const files = resetQaFiles(dir);
    staged = [...stageFixtures(fixtures.files, files), ...stageScenarioFiles(files), ...stageMade(files)];
    given = staged.map(path => relative(files, path));
  } catch (error) {
    return fail('environment', `The files for QA could not be copied: ${error instanceof Error ? error.message : String(error)}`);
  }
  const settings = { apps: input('apps'), command: input('command'), ready_path: input('ready_path'), seed: input('seed'), base: input('base'), login, users: input('users') };
  const started = await readyApps(settings, DEADLINE);
  if ('problem' in started) return fail(started.problem, started.error);
  const signedOut = await signInProblem(settings, started.apps[0]?.url ?? '');
  if (signedOut) {
    stopApp();
    return fail('sign-in', signedOut);
  }
  const isGuest = !login.trim();
  const lanes = laneCount(login, users);
  // A round cut off by a crash goes on with what its testers gave back.
  if (!cutOff(asked.map(({ id, device }) => ({ id, device })), lanes, dir)) planLanes(asked, lanes, dir);
  startWave(dir);
  for (let lane = 1; lane <= lanes; lane += 1) writeFileSync(join(laneDir(lane, dir), 'accounts.json'), JSON.stringify(isGuest ? [] : (users[lane - 1] ?? [])));
  const missing = noteMissing([...new Set(asked.map(c => c.id))], given);
  emit({
    apps: started.apps.map(app => (started.apps.length === 1 ? app.url : `${app.name}: ${app.url}`)).join('\n'),
    login: isGuest ? 'no' : 'yes',
    users: isGuest ? '' : users[0]?.length === 2 ? 'a first and a second user' : 'a first user only',
    fixtures: [...staged, ...(fixtures.truncated ? [`(only the first ${fixtures.files.length} files of qa_fixtures)`] : []), ...missing].join('\n'),
    decisions: existsSync(join(dir, 'decisions.md')) ? readFileSync(join(dir, 'decisions.md'), 'utf8').trim() : '',
    lanes,
    problem: '',
    error: '',
  });
}

await start();
