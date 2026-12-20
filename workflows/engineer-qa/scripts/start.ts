// Starts the project's apps for blind QA and wires the tester's only tools: Playwright's test MCP
// server, whose browser tools record what the tester does as Playwright code, and whose generator
// writes each scenario down as a test that replays without a model. The tester cannot read the
// code it is testing. The pack signs in once with qa_login_test, without a model, and every page
// and test of the tester starts from the saved session: the server never gets the secrets. The
// tester adds only the files of qa_fixtures and those the plan's scenarios name. A start that fails is a QA result, not a node failure: what is missing
// on this machine or in its environment is said, never blamed on the change.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { emit, input } from 'archon:script';
import { loginProblem, MCP_FILE, playwrightDir, QA_DIR, SCENARIO_FILES, secretNames, signIn, startApps, stopApp, writeTestProject } from '../../.shared/qa-app.ts';
import { fixtureFiles } from '../../.shared/qa-env.ts';

// The step's own limit, under Archon's 30 minutes for it: room to stop the apps and say why.
const DEADLINE = Date.now() + 25 * 60_000;
const dir = QA_DIR();

/** Copies the fixture files into `<files>/repo/`, under their paths in the repository; returns the copies. */
function stageFixtures(fixtures: string[], files: string): string[] {
  rmSync(files, { recursive: true, force: true });
  mkdirSync(files, { recursive: true });
  return fixtures.map(file => {
    if (!lstatSync(file).isFile()) throw new Error(`${file} is no longer a plain file`);
    const copy = join(files, 'repo', relative(process.cwd(), file));
    mkdirSync(dirname(copy), { recursive: true });
    copyFileSync(file, copy);
    return copy;
  });
}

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

/** `desktop`, and `mobile` when the settings allow the phone and the plan has mobile requirements of its own. */
function projects(): string[] | string {
  const allowed = input('devices').split(',').map(d => d.trim()).filter(Boolean);
  const unknown = allowed.filter(d => d !== 'desktop' && d !== 'mobile');
  if (unknown.length) return `qa_devices must list desktop, mobile or both, not "${input('devices')}"`;
  const planned = existsSync(join(dir, 'mobile')) && readFileSync(join(dir, 'mobile'), 'utf8').trim() === 'true';
  return allowed.includes('mobile') && planned ? ['desktop', 'mobile'] : ['desktop'];
}

async function start() {
  // Each tester round records its tests anew; a round that fails before the tester runs leaves
  // none, so no replay runs a continued run's tests against apps it did not start.
  rmSync(join(dir, 'tests'), { recursive: true, force: true });
  rmSync(join(dir, 'results.json'), { force: true });
  const scenarios = existsSync(join(dir, 'scenarios.md')) ? readFileSync(join(dir, 'scenarios.md'), 'utf8').trim() : '';
  const fail = (problem: string, error: string) => emit({ apps: '', projects: '', scenarios, login: '', fixtures: '', problem, error });
  if (!scenarios) return fail('no-scenarios', '');
  const playwright = playwrightDir();
  if (!playwright) return fail('tool-missing', 'playwright-mcp, and the Playwright test runner it brings, is not installed on this machine: run toolchain/setup.sh');
  const devices = projects();
  if (typeof devices === 'string') return fail('not-configured', devices);
  const loginTest = input('login_test');
  const login = loginProblem(loginTest);
  if (login) return fail('environment', login);
  const fixtures = fixtureFiles(input('fixtures'));
  if (fixtures.problems.length) return fail('environment', `qa_fixtures: ${fixtures.problems.join(' ')}`);
  // Copied now, before the seed and the apps run and could change them.
  let staged: string[];
  try {
    staged = [...stageFixtures(fixtures.files, join(dir, 'files')), ...stageScenarioFiles(join(dir, 'files'))];
  } catch (error) {
    return fail('environment', `The files for QA could not be copied: ${error instanceof Error ? error.message : String(error)}`);
  }
  const started = await startApps(
    { apps: input('apps'), command: input('command'), ready_path: input('ready_path'), seed: input('seed'), base: input('base'), login: loginTest },
    DEADLINE,
  );
  if ('problem' in started) return fail(started.problem, started.error);
  writeTestProject(started.apps, devices.includes('mobile'), loginTest, playwright);
  const signedIn = signIn(loginTest);
  if (signedIn.error) {
    stopApp();
    return fail('environment', signedIn.error);
  }
  // The tests the tester writes run inside this server: it gets the saved session and none of the
  // sign-in secrets, which `env -u` takes out of whatever environment it inherits.
  const unset = secretNames(loginTest).flatMap(name => ['-u', name]);
  writeFileSync(MCP_FILE, JSON.stringify({
    mcpServers: {
      playwright: {
        command: 'sh',
        args: ['-c', 'cd "$1" || exit 1; shift; exec "$@"', 'sh', dir, 'env', ...unset, `EW_QA_AUTH=${signedIn.auth}`, 'node', join(playwright, 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs'],
      },
    },
  }));
  emit({
    apps: started.apps.map(app => (started.apps.length === 1 ? app.url : `${app.name}: ${app.url}`)).join('\n'),
    projects: devices.join(','),
    scenarios,
    login: loginTest.trim() ? 'yes' : 'no',
    fixtures: [...staged, ...(fixtures.truncated ? [`(only the first ${fixtures.files.length} files of qa_fixtures)`] : [])].join('\n'),
    problem: '',
    error: '',
  });
}

await start();
