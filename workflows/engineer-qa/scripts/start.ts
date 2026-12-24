// Gets everything ready for the testers of blind QA: the project's apps, which may have been started
// while the code was reviewed, the sign-in of the test accounts, the files the scenarios need, and
// the lanes, one per line of qa_users, with the checks dealt out to them. A tester has a browser
// and nothing else: it cannot read the code, and no secret of qa_login_test reaches it. A start
// that fails is a QA result, not a node failure: what is missing on this machine or in its
// environment is said, never blamed on the change.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { emit, input } from 'archon:script';
import { readyApps } from '../../.shared/qa-ahead.ts';
import { laneCount, laneDir, loginProblem, MADE_DIR, playwrightDir, QA_DIR, qaUsers, SCENARIO_FILES, signIn, stopApp } from '../../.shared/qa-app.ts';
import { cutOff, planLanes, startWave } from '../../.shared/qa-lanes.ts';
import { fixtureFiles, resetQaFiles, stageFixtures } from '../../.shared/qa-env.ts';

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
    const scenario = f.scenario.replace(/[^\w.-]/g, '_');
    const file = join(files, 'scenarios', scenario, f.name);
    if (!f.name || f.name === '.' || f.name === '..' || /[/\\\0]/.test(f.name)) return `(left out: "${f.name}" of ${f.scenario}, which is not a file name)`;
    if (written.has(file)) return `(left out: a second "${f.name}" of ${f.scenario})`;
    written.add(file);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, f.content);
    return file;
  });
}

/** Copies the files the author made for the scenarios; a tester may change its copy, never the file. */
function stageMade(files: string): string[] {
  if (!existsSync(MADE_DIR())) return [];
  const made = readdirSync(MADE_DIR(), { withFileTypes: true }).filter(entry => entry.isFile() && !entry.name.startsWith('.'));
  return made.map(({ name }) => {
    cpSync(join(MADE_DIR(), name), join(files, 'made', name));
    return join(files, 'made', name);
  });
}

/** The checks asked for, `<ID>@<device>`: the pack's journal gives them. */
function checks() {
  const plan = join(dir, 'scenarios.json');
  const main = new Set((existsSync(plan) ? (JSON.parse(readFileSync(plan, 'utf8')) as { id: string; main: boolean }[]) : []).filter(s => s.main).map(s => s.id));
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
  try {
    const files = resetQaFiles(dir);
    staged = [...stageFixtures(fixtures.files, files), ...stageScenarioFiles(files), ...stageMade(files)];
  } catch (error) {
    return fail('environment', `The files for QA could not be copied: ${error instanceof Error ? error.message : String(error)}`);
  }
  const started = await readyApps({ apps: input('apps'), command: input('command'), ready_path: input('ready_path'), seed: input('seed'), base: input('base'), login, users: input('users') }, DEADLINE);
  if ('problem' in started) return fail(started.problem, started.error);
  const signedIn = signIn(login, input('users'), started.apps[0]?.url ?? '');
  if (signedIn.error) {
    stopApp();
    return fail('sign-in', signedIn.error);
  }
  const isGuest = !login.trim();
  const lanes = laneCount(login, users);
  // A round cut off by a crash goes on with what its testers gave back.
  if (!cutOff(asked.map(({ id, device }) => ({ id, device })), lanes, dir)) planLanes(asked, lanes, dir);
  startWave(dir);
  signedIn.lanes.forEach((_, index) => writeFileSync(join(laneDir(index + 1, dir), 'accounts.json'), JSON.stringify(isGuest ? [] : (users[index] ?? []))));
  emit({
    apps: started.apps.map(app => (started.apps.length === 1 ? app.url : `${app.name}: ${app.url}`)).join('\n'),
    login: isGuest ? 'no' : 'yes',
    users: isGuest ? '' : users[0]?.length === 2 ? 'a first and a second user' : 'a first user only',
    fixtures: [...staged, ...(fixtures.truncated ? [`(only the first ${fixtures.files.length} files of qa_fixtures)`] : [])].join('\n'),
    decisions: existsSync(join(dir, 'decisions.md')) ? readFileSync(join(dir, 'decisions.md'), 'utf8').trim() : '',
    lanes,
    problem: '',
    error: '',
  });
}

await start();
