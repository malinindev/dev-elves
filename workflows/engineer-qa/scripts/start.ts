// Starts the project's apps for blind QA and wires the tester's only tools: Playwright's test MCP
// server, whose browser tools record what the tester does as Playwright code, and whose generator
// writes each scenario down as a test that replays without a model. The tester cannot read the
// code it is testing. The pack signs in once with qa_login_test, without a model, and every page
// and test of the tester starts from the saved session: the server never gets the secrets. The
// tester adds only the files of qa_fixtures and those the plan's scenarios name, copied into
// `qa/files/`, inside the QA project its browser tool works in. A start that fails is
// a QA result, not a node failure: what is missing on this machine or in its environment is said,
// never blamed on the change. Each line of qa_users is a lane: up to three testers work at once,
// each with its own accounts, sessions and MCP config, and start deals the checks out to them. A
// round over some checks leaves the results and recordings of the others as they are.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { emit, input, packDir } from 'archon:script';
import { laneCount, loginProblem, playwrightDir, QA_DIR, qaUsers, SCENARIO_FILES, signIn, startApps, stopApp, writeTestProject, writeTesterConfigs } from '../../.shared/qa-app.ts';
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

/** The checks asked for, `<ID>@<device>`: the pack's journal gives them, a device the settings do not allow left out. */
const checks = () => input('checks').split(',').filter(Boolean).map(key => ({ id: key.slice(0, key.lastIndexOf('@')), device: key.slice(key.lastIndexOf('@') + 1) }));

async function start() {
  const asked = checks();
  const scenarios = existsSync(join(dir, 'scenarios.md')) ? readFileSync(join(dir, 'scenarios.md'), 'utf8').trim() : '';
  const fail = (problem: string, error: string) => emit({ apps: '', login: '', users: '', fixtures: '', decisions: '', lanes: 0, problem, error });
  if (!scenarios || !asked.length) return fail('no-scenarios', '');
  const playwright = playwrightDir();
  if (!playwright) return fail('tool-missing', 'playwright-mcp, and the Playwright test runner it brings, is not installed on this machine: run toolchain/setup.sh');
  const loginTest = input('login_test');
  const login = loginProblem(loginTest);
  if (login) return fail('environment', login);
  const users = qaUsers(input('users'));
  if (typeof users === 'string') return fail('not-configured', users);
  const fixtures = fixtureFiles(input('fixtures'));
  if (fixtures.problems.length) return fail('environment', `qa_fixtures: ${fixtures.problems.join(' ')}`);
  // Copied now, before the seed and the apps run and could change them.
  let staged: string[];
  try {
    const files = resetQaFiles(dir);
    staged = [...stageFixtures(fixtures.files, files), ...stageScenarioFiles(files)];
  } catch (error) {
    return fail('environment', `The files for QA could not be copied: ${error instanceof Error ? error.message : String(error)}`);
  }
  const started = await startApps(
    { apps: input('apps'), command: input('command'), ready_path: input('ready_path'), seed: input('seed'), base: input('base'), login: loginTest, users: input('users') },
    DEADLINE,
  );
  if ('problem' in started) return fail(started.problem, started.error);
  const second = Boolean(loginTest.trim()) && users[0]?.length === 2;
  writeTestProject(started.apps, input('devices').includes('mobile'), loginTest, playwright, second);
  const signedIn = signIn(loginTest, input('users'));
  if (signedIn.error) {
    stopApp();
    return fail('environment', signedIn.error);
  }
  const lanes = laneCount(loginTest, users);
  // A round cut off by a crash goes on: what its testers recorded stays.
  if (!cutOff(asked, lanes, dir)) planLanes(asked, lanes);
  startWave(dir);
  const guard = join(packDir(), '.shared', 'qa-tool-guard.ts');
  signedIn.lanes.forEach((_, index) => writeFileSync(join(dir, 'lanes', String(index + 1), 'accounts.json'), JSON.stringify(loginTest.trim() ? (users[index] ?? []) : [])));
  writeTesterConfigs(signedIn.lanes, loginTest, playwright, guard);
  emit({
    apps: started.apps.map(app => (started.apps.length === 1 ? app.url : `${app.name}: ${app.url}`)).join('\n'),
    login: loginTest.trim() ? 'yes' : 'no',
    users: loginTest.trim() ? (second ? 'a first and a second user' : 'a first user only') : '',
    fixtures: [...staged, ...(fixtures.truncated ? [`(only the first ${fixtures.files.length} files of qa_fixtures)`] : [])].join('\n'),
    decisions: existsSync(join(dir, 'decisions.md')) ? readFileSync(join(dir, 'decisions.md'), 'utf8').trim() : '',
    lanes,
    problem: '',
    error: '',
  });
}

await start();
