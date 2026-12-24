import { describe, expect, test } from 'bun:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stopApp, writeTestProject } from '../workflows/.shared/qa-app.ts';
import { type Answer, type Check, MAX_ATTEMPTS, pickGroup, planLanes, recordSessions } from '../workflows/.shared/qa-lanes.ts';
import { fakePlaywright, outcomes, PACK, profileHome, runScript, scratch, writeJson } from './helpers.ts';

const onDesktop = (...ids: string[]) => ids.map(id => ({ id, device: 'desktop' }));

describe('an app that stops during QA', () => {
  /** A lane with AE1-AE3 in hand and AE4 queued, whose app ran on a port nothing answers now. */
  async function stoppedApp(start: string, step = 'lane-record') {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const qa = join(artifacts, 'qa');
    mkdirSync(join(qa, 'tests'), { recursive: true });
    planLanes(onDesktop('AE1', 'AE2', 'AE3', 'AE4'), 1, qa);
    pickGroup(1, qa);
    writeFileSync(join(qa, 'lanes', '1', 'accounts.json'), '[]');
    for (const id of ['AE1', 'AE2']) writeFileSync(join(qa, 'tests', `${id}.spec.ts`), 'test');
    const gone = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const url = `http://localhost:${gone.port}`;
    gone.stop(true);
    writeJson(join(artifacts, 'qa-runtime', 'apps.json'), [{ name: 'shop', url, ready: '/' }]);
    writeJson(join(artifacts, 'qa-runtime', 'settings.json'), { apps: `- name: shop\n  paths: [apps/shop/]\n  start: ${start}\n`, command: '', ready_path: '/', seed: '', base: 'HEAD', login: '', users: '' });
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    const answer = { results: [{ id: 'AE1', status: 'pass' }, { id: 'AE2', status: 'fail' }, { id: 'AE3', status: 'blocked', blocked_by: 'tool', evidence: 'net::ERR_CONNECTION_REFUSED' }].map(r => ({ device: 'desktop', observed: 'seen', test: `tests/${r.id}.spec.ts`, blocked_by: '', evidence: '', ...r })), summary: '' };
    const listing = outcomes(artifacts, [{ node_id: 'qa__testers.tester-1', state: 'completed', output: answer, loop_group_path: [{ groupId: 'qa__testers', iteration: 1 }] }]);
    const env = { PATH: `${bin}:${process.env.PATH}`, NODE_OUTCOMES_FILE: listing };
    // A round cut off before its record step takes the group in hand in its next pick, the same way.
    const recorded = runScript(`engineer-qa/scripts/${step}.ts`, { lanes: '1' }, { artifacts, cwd: dir, env });
    const lane = (file: string) => JSON.parse(readFileSync(join(qa, 'lanes', '1', file), 'utf8'));
    const answers = await fetch(url).then(r => r.text(), () => 'nothing');
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir, env });
    return { recorded, answers, results: lane('results.json'), queue: lane('queue.json'), current: lane('current.json') };
  }

  test('is started again on its port, and what the tester saw on it, but a pass, is checked again', async () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('back')).listen(process.env.PORT)"`;
    const { recorded, answers, results, queue } = await stoppedApp(server);
    expect(recorded.output).toEqual({ finished: false });
    expect(answers).toBe('back');
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass']);
    expect(queue.map((c: Check) => `${c.id} ${c.attempt}`)).toEqual(['AE4 1', 'AE2 2', 'AE3 2']);
    expect(queue[1]).toMatchObject({ note: 'The app (shop) stopped during that session and was started again: check it again.', seen: { status: 'fail', observed: 'seen' } });
  }, 60_000);

  test("in a round cut off before its record step, the next pick does the same before it gives out a group", async () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('back')).listen(process.env.PORT)"`;
    const { recorded, answers, results, current } = await stoppedApp(server, 'lane-pick');
    expect(answers).toBe('back');
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass']);
    expect(current.checks.map((c: Check) => c.id)).toEqual(['AE4', 'AE2', 'AE3']);
    expect(recorded.output?.work1).toContain('The app (shop) stopped during that session and was started again');
  }, 60_000);

  test('that does not start again leaves the checks not done as not checked, with why', async () => {
    const { recorded, results, queue } = await stoppedApp('echo emulator crashed; exit 1');
    expect(recorded.output).toEqual({ finished: true });
    expect(queue).toEqual([]);
    // What the tester saw during that session stands, with what happened: the change may have stopped the app.
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass', 'AE4 blocked', 'AE2 fail', 'AE3 blocked']);
    expect(results[1].observed).toStartWith('Not checked: the app (shop) was started again during QA and did not start: ');
    expect(results[1].observed).toContain('emulator crashed');
    expect(results[2]).toMatchObject({ test: 'tests/AE2.spec.ts', observed: expect.stringMatching(/^seen \(Seen while the app \(shop\) was started again during QA and did not start: .*emulator crashed/s) });
  }, 60_000);
});

describe('passing tests replayed on freshly started apps', () => {
  const installed = Bun.which('playwright-mcp');
  const real = installed ? [join(dirname(realpathSync(installed)), 'node_modules', 'playwright')].find(dir => existsSync(join(dir, 'cli.js'))) : undefined;

  test.skipIf(!real)('a pass whose test relies on what the tester made by hand goes back to its lane, on a running app; one that makes its own data is kept', async () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const qa = join(artifacts, 'qa');
    // An app whose folders live in memory: a start begins with none, as a reset emulator does.
    const app = join(dir, 'app.ts');
    writeFileSync(app, `const folders: string[] = [];
Bun.serve({ port: Number(process.env.PORT), fetch: request => {
  const url = new URL(request.url);
  if (url.pathname === '/make') folders.push(url.searchParams.get('name') ?? '');
  if (url.pathname === '/crash') setTimeout(() => process.exit(1), 50);
  return new Response('<ul>' + folders.map(f => '<li>' + f + '</li>').join('') + '</ul>', { headers: { 'content-type': 'text/html' } });
} });
`);
    const free = Bun.serve({ port: 0, fetch: () => new Response('') });
    const url = `http://localhost:${free.port}`;
    free.stop(true);
    const previous = process.env.ARTIFACTS_DIR;
    process.env.ARTIFACTS_DIR = artifacts;
    try {
      mkdirSync(join(qa, 'tests'), { recursive: true });
      writeJson(join(artifacts, 'qa-runtime', 'apps.json'), [{ name: 'notes', url, ready: '/' }]);
      writeJson(join(artifacts, 'qa-runtime', 'settings.json'), { apps: `- name: notes\n  paths: [app.ts]\n  start: ${process.execPath} ${app}\n`, command: '', ready_path: '/', seed: '', base: 'HEAD', login: '', users: '' });
      writeTestProject([{ name: 'notes', url }], false, String(real));
      const spec = (body: string) => `import { test, expect } from 'ew-qa';\ntest('t', async ({ page }) => {\n${body}\n});\n`;
      planLanes(onDesktop('AE1', 'AE2'), 1, qa);
      writeFileSync(join(qa, 'tests', 'AE2.spec.ts'), spec("  await page.goto('/crash');\n  await expect(page.getByText('Board')).toBeVisible({ timeout: 2000 });"));
      writeFileSync(join(qa, 'tests', 'AE1.spec.ts'), spec("  await page.goto('/make?name=AE1 Notes');\n  await expect(page.getByText('AE1 Notes')).toBeVisible();"));
      pickGroup(1, qa);
      writeFileSync(join(qa, 'lanes', '1', 'accounts.json'), '[]');
      const pass = (id: string): Answer => ({ id, device: 'desktop', status: 'pass', observed: 'seen', test: `tests/${id}.spec.ts`, blocked_by: '', evidence: '' });
      await recordSessions(1, () => ({ results: [pass('AE1'), pass('AE2')], summary: '' }), join(PACK, '.shared', 'qa-tool-guard.ts'), qa);
      const lane = (file: string) => JSON.parse(readFileSync(join(qa, 'lanes', '1', file), 'utf8'));
      expect(lane('results.json')).toEqual([expect.objectContaining({ id: 'AE1', status: 'pass', test: 'tests/AE1.spec.ts', fresh: true })]);
      expect(lane('queue.json')).toEqual([expect.objectContaining({ id: 'AE2', attempt: 2, note: expect.stringContaining('failed when replayed on the apps started again after the seed') })]);
      // The replay of AE2 stopped the app; the tester the check goes back to gets it running again.
      expect(await fetch(url).then(r => r.ok, () => false)).toBe(true);
      // On the last attempt the pass stands without its test, with why.
      pickGroup(1, qa);
      writeFileSync(join(qa, 'lanes', '1', 'current.json'), JSON.stringify({ checks: [{ id: 'AE2', device: 'desktop', attempt: MAX_ATTEMPTS, note: '' }], started: 0 }));
      await recordSessions(1, () => ({ results: [pass('AE2')], summary: '' }), join(PACK, '.shared', 'qa-tool-guard.ts'), qa);
      expect(lane('queue.json')).toEqual([]);
      expect(lane('results.json')).toEqual([
        expect.objectContaining({ id: 'AE1', fresh: true }),
        expect.objectContaining({ id: 'AE2', status: 'pass', test: '', observed: expect.stringContaining('failed when replayed on the apps started again, so it is not kept') }),
      ]);
    } finally {
      stopApp();
      process.env.ARTIFACTS_DIR = previous;
    }
  }, 180_000);
});

describe('blind QA start', () => {
  const login = "await page.goto('/login');\nawait page.fill('#email', process.env.QA_EMAIL);\nawait page.fill('#password', process.env.QA_PASSWORD);";
  function start(inputs: Record<string, string>, { env = {}, scenarios = '## AE1: a\n\nsteps\n', scenarioFiles = [], playwright = true }: { env?: Record<string, string>; scenarios?: string; scenarioFiles?: unknown[]; playwright?: boolean } = {}) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const artifacts = join(dir, 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    if (scenarios) writeFileSync(join(artifacts, 'qa', 'scenarios.md'), scenarios);
    if (scenarioFiles.length) writeFileSync(join(artifacts, 'qa', 'scenario-files.json'), JSON.stringify(scenarioFiles));
    mkdirSync(join(dir, 'fixtures', 'pdf'), { recursive: true });
    writeFileSync(join(dir, 'fixtures', 'pdf', 'one.pdf'), 'pdf');
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    let path = `${bin}:${process.env.PATH}`;
    if (playwright) fakePlaywright(bin);
    else {
      // Only bun, git and the system's own tools: no playwright-mcp.
      for (const tool of ['bun', 'git']) symlinkSync(String(Bun.which(tool)), join(bin, tool));
      path = `${bin}:/usr/bin:/bin`;
    }
    const server = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
    const all = { checks: 'AE1@desktop', command: server, ready_path: '/', apps: '', devices: 'desktop', login_test: '', users: '', fixtures: '', seed: '', base, ...inputs };
    const result = runScript('engineer-qa/scripts/start.ts', all, { artifacts, cwd: dir, env: { PATH: path, ...env } });
    const stop = () => runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir });
    if (result.output?.problem) stop();
    return { ...result, dir, artifacts, stop, inputs: all, path };
  }
  test("the tester's browser is Playwright's test MCP server, signed in from a session saved before it starts; no secret reaches it", () => {
    const result = start({ login_test: login }, { env: { QA_EMAIL: 'qa@example.com', QA_PASSWORD: "p'a#ss" } });
    expect(result.output).toMatchObject({ problem: '', login: 'yes', decisions: '' });
    const qa = join(result.artifacts, 'qa');
    // The sign-in runs on its own, once; the tester's seed only opens the app.
    expect(readFileSync(join(qa, 'runs.log'), 'utf8')).toBe('sign-in\n');
    expect(readFileSync(join(qa, 'sign-in.spec.ts'), 'utf8')).toContain("  await page.fill('#email', process.env.QA_EMAIL);");
    expect(readFileSync(join(qa, 'tests', 'seed.spec.ts'), 'utf8')).not.toContain('QA_EMAIL');
    const config = readFileSync(join(qa, 'playwright.config.mjs'), 'utf8');
    expect(config).toContain('storageState: process.env.EW_QA_AUTH || undefined');
    expect(config).not.toContain("name: 'mobile'");
    // An action or a page load that never completes fails the step instead of holding the tester.
    expect(config).toContain('actionTimeout: 10000,');
    expect(config).toContain('navigationTimeout: 30000,');
    // One tester: qa_login_test signs in one account, which lanes could not share.
    expect(result.output?.lanes).toBe(1);
    expect(existsSync(join(result.dir, '.ew-qa-mcp-2.json'))).toBe(false);
    const server = JSON.parse(readFileSync(join(result.dir, '.ew-qa-mcp-1.json'), 'utf8')).mcpServers.playwright;
    // Behind the guard that ends a call over its limit.
    expect(server.command).toBe(process.execPath);
    // The guard gives the QA project as the workspace, where the tests and the tester's files are,
    // and logs the lane's error answers.
    expect(server.args.slice(0, 6)).toEqual([join(PACK, '.shared', 'qa-tool-guard.ts'), '300000', qa, join(qa, 'lanes', '1', 'tool-errors.jsonl'), 'sh', '-c']);
    const [cwd, env, ...rest] = server.args.slice(8);
    const auth = rest[4].replace(/^EW_QA_AUTH=/, '');
    expect([cwd, env, ...rest]).toEqual([qa, 'env', '-u', 'QA_EMAIL', '-u', 'QA_PASSWORD', `EW_QA_AUTH=${auth}`, 'EW_QA_AUTH_SECOND=', 'EW_QA_OUT=./tester-results/lane-1', 'node', join(result.dir, 'bin', 'node_modules', 'playwright', 'cli.js'), 'run-test-mcp-server', '--headless', '-c', 'playwright.config.mjs']);
    // The session is outside the artifacts, where neither an upload nor a copy of the run reaches it.
    expect(auth.startsWith(result.artifacts)).toBe(false);
    expect(statSync(join(auth, '..')).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(auth, 'utf8')).cookies[0].value).toBe('qa@example.com');
    // What the server runs gets the session and not the secrets it inherits.
    const seen = execFileSync('sh', [...server.args.slice(5, server.args.indexOf('node')), 'sh', '-c', 'printf "%s|%s" "$EW_QA_AUTH" "${QA_EMAIL-unset}"'], { encoding: 'utf8', env: { ...process.env, QA_EMAIL: 'qa@example.com' } });
    expect(seen).toBe(`${auth}|unset`);
    expect(spawnSync('grep', ['-rl', 'qa@example.com', result.artifacts], { encoding: 'utf8' }).stdout).toBe('');
    result.stop();
    expect(existsSync(auth)).toBe(false);
    expect(existsSync(join(result.dir, '.ew-qa-mcp-1.json'))).toBe(false);
  });
  test('a sign-in that fails is the environment, said without its secrets', () => {
    const result = start({ login_test: login }, { env: { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'hunter22', QA_FAIL_SIGN_IN: '1' } });
    expect(result.output).toMatchObject({ problem: 'environment' });
    expect(String(result.output?.error)).toStartWith('qa_login_test did not sign in (exit 1, tried twice). Its log ends with:\nthe sign-in page rejected [secret] with [secret]');
    expect(existsSync(join(result.dir, '.ew-qa-mcp-1.json'))).toBe(false);
  });
  test('a sign-in that fails once, on an app that has just started, is tried again', () => {
    const result = start({ login_test: login }, { env: { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'hunter22', QA_FAIL_SIGN_IN: 'once' } });
    expect(result.output).toMatchObject({ problem: '', login: 'yes' });
    result.stop();
  });
  test('the account that could not sign in is named by its place before the log, by its name only in it', () => {
    const result = start({ login_test: "await page.goto('/sign-in?user=' + process.env.EW_QA_USER);", users: 'ann@example.com' }, { env: { QA_FAIL_SIGN_IN: '1' } });
    const [why, log] = String(result.output?.error).split('\n');
    expect(why).toBe('qa_login_test did not sign in the first user of line 1 of qa_users (exit 1, tried twice). Its log ends with:');
    expect(log).toStartWith('ann@example.com: ');
  });
  test('the accounts of qa_users each sign in, through EW_QA_USER, which is no secret; a line of them is a lane of its own', () => {
    const users = "await page.goto('/sign-in?user=' + process.env.EW_QA_USER);";
    const result = start({ login_test: users, users: 'ann@example.com, bob@example.com\ncat@example.com, dan@example.com', checks: 'AE1@desktop,AE2@desktop,AE3@desktop,AE4@desktop' });
    expect(result.output).toMatchObject({ problem: '', users: 'a first and a second user', lanes: 2 });
    const qa = join(result.artifacts, 'qa');
    expect(readFileSync(join(qa, 'runs.log'), 'utf8')).toBe('sign-in ann@example.com\nsign-in bob@example.com\nsign-in cat@example.com\nsign-in dan@example.com\n');
    expect(readFileSync(join(qa, 'tests', 'seed-second-user.spec.ts'), 'utf8')).toContain('EW_QA_AUTH_SECOND');
    expect(readFileSync(join(qa, 'tests', 'seed-slow-network.spec.ts'), 'utf8')).toContain('slowNetwork: true');
    // Each lane's tester works with its own accounts, on the checks dealt to it.
    for (const [lane, first, second] of [[1, 'ann', 'bob'], [2, 'cat', 'dan']] as const) {
      const server = JSON.parse(readFileSync(join(result.dir, `.ew-qa-mcp-${lane}.json`), 'utf8')).mcpServers.playwright;
      const env = (name: string) => server.args.find((arg: string) => arg.startsWith(`${name}=`)).slice(name.length + 1);
      expect(JSON.parse(readFileSync(env('EW_QA_AUTH'), 'utf8')).cookies[0].value).toBe(`${first}@example.com`);
      expect(JSON.parse(readFileSync(env('EW_QA_AUTH_SECOND'), 'utf8')).cookies[0].value).toBe(`${second}@example.com`);
      expect(env('EW_QA_OUT')).toBe(`./tester-results/lane-${lane}`);
      expect(JSON.parse(readFileSync(join(qa, 'lanes', String(lane), 'accounts.json'), 'utf8'))).toEqual([`${first}@example.com`, `${second}@example.com`]);
    }
    expect(JSON.parse(readFileSync(join(qa, 'lanes', '2', 'queue.json'), 'utf8')).map((c: { id: string }) => c.id)).toEqual(['AE4']);
    expect(existsSync(join(result.dir, '.ew-qa-mcp-3.json'))).toBe(false);
    result.stop();
    // One account, or none: no second user, and no page of one.
    const one = start({ login_test: users, users: 'qa-owner@example.com' });
    expect(one.output).toMatchObject({ problem: '', users: 'a first user only', lanes: 1 });
    expect(existsSync(join(one.artifacts, 'qa', 'tests', 'seed-second-user.spec.ts'))).toBe(false);
    one.stop();
    for (const [listed, error] of [
      ['a, b, c', 'names 3 accounts on a line'],
      ['a\nb\nc\nd', 'QA runs 3 testers at most'],
      ['a, b\nc', 'the same number of accounts'],
      ['a, b\nb, c', 'names an account twice'],
    ]) expect(start({ login_test: users, users: listed }).output).toMatchObject({ problem: 'not-configured', error: expect.stringContaining(error) });
  });
  test('with no sign-in one guest tester works, as testers without accounts would share the data', () => {
    const result = start({});
    expect(result.output).toMatchObject({ problem: '', login: 'no', lanes: 1 });
    expect(existsSync(join(result.artifacts, 'qa', 'runs.log'))).toBe(false);
    expect(JSON.parse(readFileSync(join(result.dir, '.ew-qa-mcp-1.json'), 'utf8')).mcpServers.playwright.args).toContain('EW_QA_AUTH=');
    expect(existsSync(join(result.dir, '.ew-qa-mcp-2.json'))).toBe(false);
    result.stop();
  });
  test('the tester has copies of the fixture files, made before the seed runs', () => {
    const seeded = join(scratch(), 'seeded');
    const result = start({ fixtures: 'fixtures', seed: `echo seeded > "${seeded}"; echo changed > fixtures/pdf/one.pdf; echo done` });
    // Inside the QA project, the workspace of the tester's browser tool; nothing in the checkout.
    const files = join(result.artifacts, 'qa', 'files');
    expect(result.output).toMatchObject({ problem: '', fixtures: join(files, 'repo', 'fixtures', 'pdf', 'one.pdf') });
    expect(readFileSync(join(files, 'repo', 'fixtures', 'pdf', 'one.pdf'), 'utf8')).toBe('pdf');
    expect(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: result.dir, encoding: 'utf8' }).split('\n').filter(line => line && !line.includes('fixtures/') && !line.includes('bin/') && !line.includes('artifacts/') && !line.includes('.ew-qa-mcp-'))).toEqual([]);
    expect(readFileSync(seeded, 'utf8')).toBe('seeded\n');
    expect(readFileSync(join(result.artifacts, 'qa-runtime', 'seed.log'), 'utf8')).toBe('done\n');
    result.stop();
  });
  test('the lanes get exactly the checks asked for, on the device each names; a phone is there when the settings allow it', () => {
    const both = start({ devices: 'desktop, mobile', checks: 'AE1@desktop,AE1@mobile' });
    expect(both.output).toMatchObject({ problem: '' });
    expect(readFileSync(join(both.artifacts, 'qa', 'playwright.config.mjs'), 'utf8')).toContain("name: 'mobile'");
    expect(JSON.parse(readFileSync(join(both.artifacts, 'qa', 'lanes', '1', 'queue.json'), 'utf8')).map((c: Check) => `${c.id}@${c.device}`)).toEqual(['AE1@desktop', 'AE1@mobile']);
    both.stop();
  });
  test('a second round leaves the recordings and results of other checks, and sets aside the one it makes again', () => {
    const first = start({});
    const qa = join(first.artifacts, 'qa');
    for (const id of ['AE1', 'AE2']) writeFileSync(join(qa, 'tests', `${id}.spec.ts`), 'test');
    writeJson(join(qa, 'results.json'), [{ id: 'AE2' }]);
    writeFileSync(join(qa, 'decisions.md'), 'AE1: a free user sees two actions.\n');
    // The round before was finished: this one is new.
    writeJson(join(qa, 'round.json'), { checks: onDesktop('AE1'), finished: true });
    first.stop();
    const again = runScript('engineer-qa/scripts/start.ts', first.inputs, { artifacts: first.artifacts, cwd: first.dir, env: { PATH: first.path } });
    expect(again.output).toMatchObject({ problem: '', decisions: 'AE1: a free user sees two actions.' });
    expect(existsSync(join(qa, 'tests', 'AE2.spec.ts'))).toBe(true);
    expect(existsSync(join(qa, 'tests', 'AE1.spec.ts'))).toBe(false);
    expect(existsSync(join(qa, 'previous', 'tests', 'AE1.spec.ts'))).toBe(true);
    expect(JSON.parse(readFileSync(join(qa, 'results.json'), 'utf8'))).toEqual([{ id: 'AE2' }]);
    first.stop();
  });
  test('the stop step removes only a secrets folder of its own', async () => {
    const result = start({});
    const elsewhere = scratch();
    writeFileSync(join(elsewhere, 'keep'), 'x');
    writeFileSync(join(result.artifacts, 'qa-runtime', 'private-dir'), elsewhere);
    // The timer that removes the saved sign-in is left running when the stop cannot remove it itself.
    const timer = Number(execFileSync('sh', ['-c', 'setsid sleep 30 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).trim());
    writeFileSync(join(result.artifacts, 'qa-runtime', 'private-timer'), String(timer));
    result.stop();
    await Bun.sleep(300);
    expect(existsSync(join(elsewhere, 'keep'))).toBe(true);
    const alive = () => { try { process.kill(timer, 0); return true; } catch { return false; } };
    expect(alive()).toBe(true);
    process.kill(timer, 'SIGTERM');
  });
  test('the files the scenarios add are files the tester may add, exactly as given, a name never a path', () => {
    const contents = ['item,amount\nPizza;24', '', '## Notes: not a scenario\n```\n'];
    const listed = [
      { scenario: 'AE2', name: 'bad-line.csv', content: contents[0] },
      { scenario: 'AE2', name: '.csv', content: contents[1] },
      { scenario: 'AE5', name: 'notes.md', content: contents[2] },
      { scenario: 'AE5', name: 'notes.md', content: 'second of the same name' },
      { scenario: 'AE5', name: '../../escape.md', content: 'x' },
    ];
    const result = start({}, { scenarios: '## AE2: bad line\n\nsteps\n', scenarioFiles: listed });
    const files = join(result.artifacts, 'qa', 'files', 'scenarios');
    const staged = [join(files, 'AE2', 'bad-line.csv'), join(files, 'AE2', '.csv'), join(files, 'AE5', 'notes.md')];
    expect(String(result.output?.fixtures).split('\n')).toEqual([...staged, '(left out: a second "notes.md" of AE5)', '(left out: "../../escape.md" of AE5, which is not a file name)']);
    expect(staged.map(file => readFileSync(file, 'utf8'))).toEqual(contents);
    result.stop();
  });
  test('no scenario, or no Playwright on this machine, is said and starts nothing', () => {
    const none = start({}, { scenarios: '' });
    expect(none.output).toMatchObject({ problem: 'no-scenarios' });
    expect(start({ checks: '' }).output).toMatchObject({ problem: 'no-scenarios' });
    const missing = start({}, { playwright: false });
    expect(missing.output).toMatchObject({ problem: 'tool-missing', error: expect.stringContaining('playwright-mcp') });
    expect(existsSync(join(missing.artifacts, 'qa-runtime'))).toBe(false);
  });
  test("a cancelled run's apps, left running, are stopped by the next start in the checkout, which gets their ports", () => {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    const probe = Bun.serve({ port: 0, fetch: () => new Response('') });
    const fixed = probe.port;
    probe.stop(true);
    // An emulator on a port of its own, as Firebase's are: a second copy cannot start beside the first.
    const app = `bun -e 'Bun.serve({ port: ${fixed}, fetch: () => new Response("emulator") }); Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
    const inputs = { checks: 'AE1@desktop', command: app, ready_path: '/', apps: '', devices: 'desktop', login_test: '', fixtures: '', seed: '', base: 'HEAD' };
    // The continued run may read the time in another zone than the cancelled one did.
    const run = (name: string, zone = 'UTC') => {
      const artifacts = join(dir, 'runs', name);
      mkdirSync(join(artifacts, 'qa'), { recursive: true });
      writeFileSync(join(artifacts, 'qa', 'scenarios.md'), '## AE1: a\n\nsteps\n');
      return { artifacts, output: runScript('engineer-qa/scripts/start.ts', inputs, { artifacts, cwd: dir, env: { PATH: `${bin}:${process.env.PATH}`, TZ: zone } }).output };
    };
    // The first run is cancelled while its tester works: nothing stops its apps.
    expect(run('cancelled').output).toMatchObject({ problem: '' });
    const next = run('continued', 'Asia/Tokyo');
    expect(next.output).toMatchObject({ problem: '' });
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })).not.toContain('.ew-qa-apps');
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts: next.artifacts, cwd: dir });
    expect(spawnSync('curl', ['-s', `http://localhost:${fixed}/`]).status).not.toBe(0);
  }, 60_000);
  test("a run that is cancelled takes its apps with it, so another checkout's start finds their ports free", async () => {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    // As under Archon: the run's process starts a step, the step starts the app and ends.
    const step = join(dir, 'step.ts');
    const settings = { apps: '', command: `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`, ready_path: '/', seed: '', base: 'HEAD', login: '', users: '' };
    writeFileSync(step, `import { startApps } from '${PACK}/.shared/qa-app.ts';\nconst started = await startApps(${JSON.stringify(settings)}, Date.now() + 30_000);\nconsole.log('apps' in started ? started.apps[0]?.url : started.error);\n`);
    const run = spawn('bash', ['-c', 'bun "$1"; sleep 60', 'bash', step], { cwd: dir, env: { ...process.env, ARTIFACTS_DIR: join(dir, 'artifacts') }, stdio: ['ignore', 'pipe', 'inherit'] });
    const url = await new Promise<string>(resolve => run.stdout.once('data', chunk => resolve(String(chunk).trim())));
    const answers = () => fetch(url).then(() => true, () => false);
    // Longer than the watcher's two seconds: a finished step does not end the app.
    await Bun.sleep(3000);
    expect(await answers()).toBe(true);
    run.kill('SIGKILL');
    const until = Date.now() + 10_000;
    while ((await answers()) && Date.now() < until) await Bun.sleep(200);
    expect(await answers()).toBe(false);
  }, 60_000);
  test('an app whose command fails is said at once, with its log', () => {
    const started = Date.now();
    const result = start({ command: 'echo port 8005 is taken >&2; exit 3' });
    expect(result.output?.problem).toBe('app-failed');
    expect(String(result.output?.error)).toContain('stopped (exit 3)');
    expect(String(result.output?.error)).toContain('port 8005 is taken');
    expect(Date.now() - started).toBeLessThan(20_000);
  }, 60_000);
  test("a sign-in variable the environment lacks, a missing fixture folder or a failed seed is the environment's fault", () => {
    expect(start({ login_test: login }, { env: { QA_PASSWORD: 'x' } }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('reads QA_EMAIL,') });
    expect(start({ login_test: `${login}\nprocess.env['QA_TOKEN'];` }, { env: { QA_EMAIL: 'q', QA_PASSWORD: 'p' } }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('in a form other than process.env.NAME') });
    expect(start({ fixtures: 'nowhere' }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('nowhere') });
    expect(start({ seed: 'echo no database >&2; exit 3' }).output).toMatchObject({ problem: 'environment', error: expect.stringContaining('no database') });
  });
});

describe('blind QA starts the apps the change touches', () => {
  const server = `node -e "require('http').createServer((q, r) => r.end('ok')).listen(process.env.PORT)"`;
  const apps = `- name: shop\n  paths: [apps/shop/]\n  start: ${server}\n- name: admin\n  paths: [apps/admin/]\n  start: ${server}\n`;
  function qaStart(changed: string, qaApps: string, devices = 'desktop', home = process.env.HOME ?? '', earlier: object[] = []) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const sh = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    sh('init', '-q');
    sh('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base');
    const base = sh('rev-parse', 'HEAD');
    mkdirSync(join(dir, changed, '..'), { recursive: true });
    writeFileSync(join(dir, changed), 'x');
    sh('add', '-A');
    sh('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'change');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    writeFileSync(join(artifacts, 'qa', 'scenarios.md'), '## AE1: a\n\nsteps\n');
    if (earlier.length) writeJson(join(artifacts, 'qa-runtime', 'earlier-apps.json'), earlier);
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    fakePlaywright(bin);
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home };
    const started = runScript('engineer-qa/scripts/start.ts', { checks: 'AE1@desktop', command: '', ready_path: '/', apps: qaApps, devices, login_test: '', fixtures: '', seed: '', base }, { artifacts, cwd: dir, env }).output;
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir, env });
    const saved = join(artifacts, 'qa-runtime', 'apps.json');
    return { problem: started?.problem, apps: String(started?.apps), settings: existsSync(join(artifacts, 'qa-runtime', 'settings.json')), names: existsSync(saved) ? JSON.parse(readFileSync(saved, 'utf8')).map((app: { name: string }) => app.name) : [] };
  }

  test('only the app whose files changed', () => {
    const started = qaStart('apps/shop/page.js', apps);
    // With how it started them, for a start again between testers.
    expect(started).toMatchObject({ problem: '', names: ['shop'], settings: true });
    expect(started.apps).toMatch(/^http:\/\/localhost:\d+$/);
  });
  test('every app when the change is in shared code', () => {
    const started = qaStart('packages/ui/button.js', apps);
    expect(started.apps.split('\n').map(line => line.split(':')[0])).toEqual(['shop', 'admin']);
  });
  test('those of the run it goes on from keep their ports, and one added to the settings since starts too', () => {
    const free = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const url = `http://localhost:${free.port}`;
    free.stop(true);
    const lines = qaStart('packages/ui/button.js', apps, 'desktop', undefined, [{ name: 'shop', url, ready: '/' }, { name: 'gone', url, ready: '/' }]).apps.split('\n');
    expect(lines[0]).toBe(`shop: ${url}`);
    expect(lines[1]).toStartWith('admin: ');
  });
  test("an app starts in the run's environment: a login profile puts no other program first", () => {
    const guarded = `- name: shop\n  paths: [apps/shop/]\n  start: case "$PATH" in /from-profile*) exit 1;; esac; ${server}\n`;
    expect(qaStart('apps/shop/page.js', guarded, 'desktop', profileHome())).toMatchObject({ problem: '' });
  });
  test('a malformed app list is a configuration problem', () => {
    expect(qaStart('apps/shop/page.js', '- name: shop\n  start: x\n')).toMatchObject({ problem: 'not-configured' });
  });
});
