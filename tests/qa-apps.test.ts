import { describe, expect, test } from 'bun:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { testerServer } from '../workflows/.shared/qa-app.ts';
import { type Check, cutOff, pickGroup, planLanes, startWave, WAVE_MS } from '../workflows/.shared/qa-lanes.ts';
import { fakePlaywright, outcomes, PACK, profileHome, runScript, scratch, writeJson } from './helpers.ts';

const onDesktop = (...ids: string[]) => ids.map(id => ({ id, device: 'desktop', main: false }));

describe('an app that stops during QA', () => {
  /** A lane with AE1-AE3 in hand and AE4 queued, whose app ran on a port nothing answers now. */
  async function stoppedApp(start: string, step = 'lane-record', { stops = true, wave = 0, login = '' } = {}) {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const qa = join(artifacts, 'qa');
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    planLanes(onDesktop('AE1', 'AE2', 'AE3', 'AE4'), 1, qa);
    writeJson(join(qa, 'lanes', 'wave.json'), Date.now() - wave);
    pickGroup(1, qa);
    writeFileSync(join(qa, 'lanes', '1', 'accounts.json'), '[]');
    const gone = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const { port } = gone;
    const url = `http://localhost:${port}`;
    await gone.stop(true);
    // An app that goes on is a process of its own: this one waits for the step and answers nothing.
    const alive = stops ? null : spawn('node', ['-e', `require('http').createServer((q, r) => r.end('ok')).listen(${port}, () => console.log('up'))`], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    if (alive) {
      await new Promise(resolve => alive.stdout.once('data', resolve));
      const began = execFileSync('ps', ['-o', 'lstart=', '-p', String(alive.pid)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } }).trim();
      mkdirSync(join(dir, '.ew-qa-apps'));
      writeFileSync(join(dir, '.ew-qa-apps', 'app.pids'), `${alive.pid} ${began}\n`);
    }
    writeJson(join(artifacts, 'qa-runtime', 'sessions.json'), [{ auth: '', second: '' }]);
    writeJson(join(artifacts, 'qa-runtime', 'apps.json'), [{ name: 'shop', url, ready: '/' }]);
    writeJson(join(artifacts, 'qa-runtime', 'settings.json'), { apps: `- name: shop\n  paths: [apps/shop/]\n  start: ${start}\n`, command: '', ready_path: '/', seed: '', base: 'HEAD', login, users: '' });
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    const answer = { results: [{ id: 'AE1', status: 'pass' }, { id: 'AE2', status: 'fail' }, { id: 'AE3', status: 'blocked', blocked_by: 'tool', evidence: 'net::ERR_CONNECTION_REFUSED' }].map(r => ({ device: 'desktop', observed: 'seen', done_before: '', looks: [], blocked_by: '', evidence: '', ...r })), summary: '' };
    const listing = outcomes(artifacts, [{ node_id: 'qa__testers.tester-1', state: 'completed', output: answer, loop_group_path: [{ groupId: 'qa__testers', iteration: 1 }] }]);
    const env = { PATH: `${bin}:${process.env.PATH}`, NODE_OUTCOMES_FILE: listing, ...(login && { QA_FAIL_SIGN_IN: '1' }) };
    // A round cut off before its record step takes the group in hand in its next pick, the same way.
    const recorded = runScript(`engineer-qa/scripts/${step}.ts`, { lanes: '1' }, { artifacts, cwd: dir, env });
    const lane = (file: string) => JSON.parse(readFileSync(join(qa, 'lanes', '1', file), 'utf8'));
    const answers = await fetch(url).then(r => r.text(), () => 'nothing');
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir, env });
    const finish = () => runScript('engineer-qa/scripts/finish.ts', { problem: '', error: '' }, { artifacts, cwd: dir, env }).output;
    return { qa, finish, recorded, answers, results: lane('results.json'), queue: lane('queue.json'), current: lane('current.json') };
  }

  test('is started again on its port, and what the tester saw on it, but a pass, is checked again', async () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('back')).listen(process.env.PORT)"`;
    const { recorded, answers, results, queue } = await stoppedApp(server);
    expect(recorded.output).toEqual({ finished: false });
    expect(answers).toBe('back');
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass']);
    expect(queue.map((c: Check) => `${c.id} ${c.attempt}`)).toEqual(['AE4 1', 'AE2 2', 'AE3 2']);
    expect(queue[1]).toMatchObject({ note: 'The app (shop) stopped during that session and was started again: check it again.', kept: { status: 'fail', observed: expect.stringMatching(/^seen/) } });
  }, 60_000);

  test("in a round cut off before its record step, the next pick does the same before it gives out a group", async () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('back')).listen(process.env.PORT)"`;
    const { recorded, answers, results, current } = await stoppedApp(server, 'lane-pick');
    expect(answers).toBe('back');
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass']);
    expect(current.checks.map((c: Check) => c.id)).toEqual(['AE4', 'AE2', 'AE3']);
    expect(recorded.output?.work1).toContain('The app (shop) stopped during that session and was started again');
  }, 60_000);

  test('testers that work for over an hour get the apps started again between two rounds, not sooner', async () => {
    const fails = 'echo started again; exit 1';
    const same = await stoppedApp(fails, 'lane-record', { stops: false, wave: WAVE_MS / 2 });
    expect(same.queue.map((c: Check) => c.id)).toEqual(['AE4', 'AE3']);
    const late = await stoppedApp(fails, 'lane-record', { stops: false, wave: WAVE_MS + 1000 });
    expect(late.queue).toEqual([]);
    expect(late.results.at(-1).observed).toStartWith('Not checked: the app was started again during QA and did not start: ');
  }, 60_000);

  test('whose accounts cannot sign in after the start: QA waits for a person, with the checks left in the queue', async () => {
    const server = `node -e "require('http').createServer((q, r) => r.end('back')).listen(process.env.PORT)"`;
    for (const step of ['lane-record', 'lane-pick']) {
      const { qa, finish, recorded, queue, current } = await stoppedApp(server, step, { login: "await page.goto('/');" });
      expect(recorded.output).toMatchObject({ finished: true });
      expect(current.checks).toEqual([]);
      expect(queue.map((c: Check) => c.id)).toEqual(['AE4', 'AE2', 'AE3']);
      expect(finish()).toMatchObject({ ran: true, passed: false, problem: 'sign-in', reason: expect.stringContaining('qa_login_test did not sign in') });
      // What was seen before stands, and nothing is called unchecked.
      expect(JSON.parse(readFileSync(join(qa, 'results.json'), 'utf8')).map((r: { id: string; status: string }) => `${r.id} ${r.status}`)).toEqual(['AE1 pass']);
      const checks = ['AE1', 'AE2', 'AE3', 'AE4'].map(id => ({ id, device: 'desktop' }));
      expect(cutOff(checks, 1, qa)).toBe(true);
      expect(pickGroup(1, qa)).toEqual([]);
      startWave(qa);
      expect(pickGroup(1, qa).map(c => c.id)).toEqual(['AE4', 'AE2', 'AE3']);
    }
  }, 60_000);

  test('that does not start again leaves the checks not done as not checked, with why', async () => {
    const { recorded, results, queue } = await stoppedApp('echo emulator crashed; exit 1');
    expect(recorded.output).toEqual({ finished: true });
    expect(queue).toEqual([]);
    // What the tester saw during that session stands, with what happened: the change may have stopped the app.
    const said = (id: string) => results.find((r: { id: string }) => r.id === id);
    expect(results.map((r: { id: string; status: string }) => `${r.id} ${r.status}`).sort()).toEqual(['AE1 pass', 'AE2 fail', 'AE3 blocked', 'AE4 blocked']);
    expect(said('AE4').observed).toStartWith('Not checked: the app (shop) was started again during QA and did not start: ');
    expect(said('AE4').observed).toContain('emulator crashed');
    expect(said('AE2').observed).toBe('seen (Seen while the app, shop, stopped during the session.)');
  }, 60_000);
});

describe('blind QA start', () => {
  const server = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
  const login = "await page.goto('/login');\nawait page.fill('#email', process.env.QA_EMAIL);\nawait page.fill('#password', process.env.QA_PASSWORD);";
  function start(inputs: Record<string, string>, { env = {}, scenarios = '## AE1: a\n\nsteps\n', scenarioFiles = [], playwright = true, main = [] }: { env?: Record<string, string>; scenarios?: string; scenarioFiles?: unknown[]; playwright?: boolean; main?: string[] } = {}) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    const base = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
    const artifacts = join(dir, 'artifacts');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    if (scenarios) writeFileSync(join(artifacts, 'qa', 'scenarios.md'), scenarios);
    if (scenarioFiles.length) writeFileSync(join(artifacts, 'qa', 'scenario-files.json'), JSON.stringify(scenarioFiles));
    writeJson(join(artifacts, 'qa', 'scenarios.json'), main.map(id => ({ id, main: true })));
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
    const all = { checks: 'AE1@desktop', command: server, ready_path: '/', apps: '', login_test: '', users: '', fixtures: '', seed: '', base, ...inputs };
    const result = runScript('engineer-qa/scripts/start.ts', all, { artifacts, cwd: dir, env: { PATH: path, ...env } });
    const stop = () => runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir });
    if (result.output?.problem) stop();
    const sessions = () => JSON.parse(readFileSync(join(artifacts, 'qa-runtime', 'sessions.json'), 'utf8')) as { auth: string; second: string }[];
    const signIns = () => (existsSync(join(artifacts, 'qa-runtime', 'sign-ins.log')) ? readFileSync(join(artifacts, 'qa-runtime', 'sign-ins.log'), 'utf8') : '');
    return { ...result, dir, artifacts, stop, sessions, signIns, inputs: all, path, home: env.HOME };
  }
  test("the sign-in runs once, before the testers, and saves a session only this user can read; no secret stays in the run", () => {
    const result = start({ login_test: login }, { env: { QA_EMAIL: 'qa@example.com', QA_PASSWORD: "p'a#ss" } });
    // One tester: qa_login_test signs in one account, which lanes could not share.
    expect(result.output).toMatchObject({ problem: '', login: 'yes', decisions: '', lanes: 1 });
    expect(result.signIns()).toBe('sign-in\n');
    const [{ auth }] = result.sessions();
    // The session is outside the artifacts, where neither an upload nor a copy of the run reaches it.
    expect(auth.startsWith(result.artifacts)).toBe(false);
    expect(statSync(join(auth, '..')).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(auth, 'utf8')).cookies[0].value).toBe('qa@example.com');
    expect(spawnSync('grep', ['-rl', 'qa@example.com', result.artifacts], { encoding: 'utf8' }).stdout).toBe('');
    // What the tester's browser runs gets the session and not the secrets it inherits.
    const { args } = testerServer('guard.ts', 1, 'desktop', auth, login, false, join(result.artifacts, 'qa'));
    const seen = execFileSync('sh', [...args.slice(3, args.indexOf('playwright-mcp')), 'sh', '-c', 'printf "%s|%s" "$PWD" "${QA_EMAIL-unset}"'], { encoding: 'utf8', env: { ...process.env, QA_EMAIL: 'qa@example.com' } });
    expect(seen).toBe(`${join(result.artifacts, 'qa')}|unset`);
    expect(args.slice(-2)).toEqual(['--storage-state', auth]);
    result.stop();
    expect(existsSync(auth)).toBe(false);
  });
  test('a sign-in that fails is a problem of its own, said without its secrets', () => {
    const result = start({ login_test: login }, { env: { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'hunter22', QA_FAIL_SIGN_IN: '1' } });
    expect(result.output).toMatchObject({ problem: 'sign-in' });
    expect(String(result.output?.error)).toStartWith('qa_login_test did not sign in (exit 1, tried twice). Its log ends with:\nthe sign-in page rejected [secret] with [secret]');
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
    expect(result.signIns()).toBe('sign-in ann@example.com\nsign-in bob@example.com\nsign-in cat@example.com\nsign-in dan@example.com\n');
    const user = (file: string) => JSON.parse(readFileSync(file, 'utf8')).cookies[0].value;
    expect(result.sessions().map(({ auth, second }) => [user(auth), user(second)])).toEqual([['ann@example.com', 'bob@example.com'], ['cat@example.com', 'dan@example.com']]);
    // Each lane's tester works with its own accounts, on the checks dealt to it.
    const lane = (n: number, file: string) => JSON.parse(readFileSync(join(result.artifacts, 'qa', 'lanes', String(n), file), 'utf8'));
    expect([1, 2].map(n => lane(n, 'accounts.json'))).toEqual([['ann@example.com', 'bob@example.com'], ['cat@example.com', 'dan@example.com']]);
    expect([1, 2].map(n => lane(n, 'queue.json').map((c: Check) => c.id))).toEqual([['AE1', 'AE3'], ['AE2', 'AE4']]);
    result.stop();
    // One account: no second user.
    const one = start({ login_test: users, users: 'qa-owner@example.com' });
    expect(one.output).toMatchObject({ problem: '', users: 'a first user only', lanes: 1 });
    expect(one.sessions()).toEqual([{ auth: expect.stringContaining('lane-1.json'), second: '' }]);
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
    expect(result.signIns()).toBe('');
    expect(result.sessions()).toEqual([{ auth: '', second: '' }]);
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
  test('the lanes get exactly the checks asked for, on the device each names, with what the plan says of the scenario', () => {
    const both = start({ checks: 'AE1@desktop,AE1@mobile' }, { main: ['AE1'] });
    expect(both.output).toMatchObject({ problem: '' });
    expect(JSON.parse(readFileSync(join(both.artifacts, 'qa', 'lanes', '1', 'queue.json'), 'utf8')).map((c: Check) => [`${c.id}@${c.device}`, c.main])).toEqual([['AE1@desktop', true], ['AE1@mobile', true]]);
    const device = (name: string) => testerServer('guard.ts', 1, name, '', '').args.join(' ');
    expect(device('desktop')).toContain('--viewport-size 1280x720');
    expect(device('mobile')).toContain('--device Pixel 7');
    both.stop();
  });
  test('a second round leaves the results and videos of other checks, and drops the video it makes again', () => {
    const first = start({});
    const qa = join(first.artifacts, 'qa');
    mkdirSync(join(qa, 'videos'));
    for (const id of ['AE1', 'AE2']) writeFileSync(join(qa, 'videos', `${id}-desktop.webm`), 'video');
    writeJson(join(qa, 'results.json'), [{ id: 'AE2' }]);
    writeFileSync(join(qa, 'decisions.md'), 'AE1: a free user sees two actions.\n');
    // The round before was finished: this one is new.
    writeJson(join(qa, 'round.json'), { checks: onDesktop('AE1'), finished: true });
    first.stop();
    const again = runScript('engineer-qa/scripts/start.ts', first.inputs, { artifacts: first.artifacts, cwd: first.dir, env: { PATH: first.path } });
    expect(again.output).toMatchObject({ problem: '', decisions: 'AE1: a free user sees two actions.' });
    expect(['AE1', 'AE2'].map(id => existsSync(join(qa, 'videos', `${id}-desktop.webm`)))).toEqual([false, true]);
    expect(JSON.parse(readFileSync(join(qa, 'results.json'), 'utf8'))).toEqual([{ id: 'AE2' }]);
    first.stop();
  });
  test('apps that were started ahead, during the review, are taken as they are; ones that no longer answer start again', () => {
    const first = start({ command: `echo start >> "$HOME/starts"; ${server}` }, { env: { HOME: scratch() } });
    const starts = () => readFileSync(join(String(first.home), 'starts'), 'utf8').trim().split('\n').length;
    const again = () => runScript('engineer-qa/scripts/start.ts', first.inputs, { artifacts: first.artifacts, cwd: first.dir, env: { PATH: first.path, HOME: String(first.home) } }).output;
    expect(again()).toMatchObject({ problem: '', apps: first.output?.apps });
    expect(starts()).toBe(1);
    first.stop();
    expect(again()).toMatchObject({ problem: '', apps: first.output?.apps });
    expect(starts()).toBe(2);
    first.stop();
  }, 30_000);
  test('an app started ahead that serves a build, or whose data a seed made, starts again when the review changed the code', () => {
    for (const [command, expected, seed] of [[`echo build >/dev/null; echo start >> "$HOME/starts"; ${server}`, 2, ''], [`echo start >> "$HOME/starts"; ${server}`, 2, 'true'], [`echo start >> "$HOME/starts"; ${server}`, 1, '']] as const) {
      const first = start({ command, seed }, { env: { HOME: scratch() } });
      const again = () => runScript('engineer-qa/scripts/start.ts', first.inputs, { artifacts: first.artifacts, cwd: first.dir, env: { PATH: first.path, HOME: String(first.home) } }).output;
      const starts = () => readFileSync(join(String(first.home), 'starts'), 'utf8').trim().split('\n').length;
      again();
      expect(starts()).toBe(1);
      execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'a fix of the review'], { cwd: first.dir });
      expect(again()).toMatchObject({ problem: '' });
      expect(starts()).toBe(expected);
      first.stop();
    }
  }, 60_000);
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
  test('a file that came with the task reaches the tester at every start; one still missing is named, and stops no other scenario', () => {
    const first = start({ checks: 'AE1@desktop,AE2@desktop' });
    const qa = join(first.artifacts, 'qa');
    const missing = () => JSON.parse(readFileSync(join(qa, 'missing-files.json'), 'utf8'));
    // What an earlier version of the pack wrote names no files.
    expect(missing()).toEqual({ AE1: [], AE2: [] });
    writeJson(join(qa, 'scenarios.json'), [{ id: 'AE1', main: false, needs: ['form 1.pdf'] }, { id: 'AE2', main: false, needs: ['form 1.pdf', 'form 2.pdf'] }]);
    mkdirSync(join(qa, 'made'));
    writeFileSync(join(qa, 'made', 'form 1.pdf'), 'one');
    const again = (checks = first.inputs.checks) => runScript('engineer-qa/scripts/start.ts', { ...first.inputs, checks: String(checks) }, { artifacts: first.artifacts, cwd: first.dir, env: { PATH: first.path } }).output;
    const copy = join(qa, 'files', 'made', 'form 1.pdf');
    for (const _ of ['second start', 'third start']) {
      expect(again()).toMatchObject({ problem: '', fixtures: `${copy}\n(missing: "form 2.pdf" of AE2)` });
      expect(readFileSync(copy, 'utf8')).toBe('one');
      // The tester's copy is its own.
      writeFileSync(copy, 'changed by the app');
    }
    expect(missing()).toEqual({ AE1: [], AE2: ['form 2.pdf'] });
    // A start that does not check AE2 leaves what was said of it.
    writeFileSync(join(qa, 'made', 'form 2.pdf'), 'two');
    again('AE1@desktop');
    expect(missing()).toEqual({ AE1: [], AE2: ['form 2.pdf'] });
    again();
    expect(missing()).toEqual({ AE1: [], AE2: [] });
    first.stop();
  }, 60_000);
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
    const inputs = { checks: 'AE1@desktop', command: app, ready_path: '/', apps: '', login_test: '', fixtures: '', seed: '', base: 'HEAD' };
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
  function qaStart(changed: string, qaApps: string, home = process.env.HOME ?? '', earlier: object[] = []) {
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
    if (earlier.length) writeJson(join(artifacts, 'qa-runtime', 'apps.json'), earlier);
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    fakePlaywright(bin);
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home };
    const started = runScript('engineer-qa/scripts/start.ts', { checks: 'AE1@desktop', command: '', ready_path: '/', apps: qaApps, login_test: '', fixtures: '', seed: '', base }, { artifacts, cwd: dir, env }).output;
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
  test('of the apps started ahead, only those the change still touches once it is reviewed', () => {
    const dir = scratch();
    const artifacts = join(dir, 'artifacts');
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8' }).trim();
    const commit = (file: string) => { mkdirSync(join(dir, file, '..'), { recursive: true }); writeFileSync(join(dir, file), 'x'); git('add', file); git('commit', '-qm', file); };
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    commit('apps/shop/page.js');
    commit('apps/admin/page.js');
    mkdirSync(join(artifacts, 'qa'), { recursive: true });
    writeFileSync(join(artifacts, 'qa', 'scenarios.md'), '## AE1: a\n\nsteps\n');
    const bin = join(dir, 'bin');
    fakePlaywright(bin);
    const env = { PATH: `${bin}:${process.env.PATH}` };
    const start = () => String(runScript('engineer-qa/scripts/start.ts', { checks: 'AE1@desktop', command: '', ready_path: '/', apps, login_test: '', fixtures: '', seed: '', base }, { artifacts, cwd: dir, env }).output?.apps);
    const admin = start().match(/^shop: \S+\nadmin: (\S+)$/)?.[1];
    git('rm', '-q', 'apps/shop/page.js');
    git('commit', '-qm', 'the review takes it back');
    expect(start()).toBe(String(admin));
    runScript('engineer-qa/scripts/stop.ts', {}, { artifacts, cwd: dir, env });
  }, 30_000);
  test('every app when the change is in shared code', () => {
    const started = qaStart('packages/ui/button.js', apps);
    expect(started.apps.split('\n').map(line => line.split(':')[0])).toEqual(['shop', 'admin']);
  });
  test('apps started again in the same run keep their ports, and one added to the settings since starts too', () => {
    const free = Bun.serve({ port: 0, fetch: () => new Response('ok') });
    const url = `http://localhost:${free.port}`;
    free.stop(true);
    const lines = qaStart('packages/ui/button.js', apps, undefined, [{ name: 'shop', url, ready: '/' }, { name: 'gone', url, ready: '/' }]).apps.split('\n');
    expect(lines[0]).toBe(`shop: ${url}`);
    expect(lines[1]).toStartWith('admin: ');
  });
  test("an app starts in the run's environment: a login profile puts no other program first", () => {
    const guarded = `- name: shop\n  paths: [apps/shop/]\n  start: case "$PATH" in /from-profile*) exit 1;; esac; ${server}\n`;
    expect(qaStart('apps/shop/page.js', guarded, profileHome())).toMatchObject({ problem: '' });
  });
  test('a malformed app list is a configuration problem', () => {
    expect(qaStart('apps/shop/page.js', '- name: shop\n  start: x\n')).toMatchObject({ problem: 'not-configured' });
  });
});
