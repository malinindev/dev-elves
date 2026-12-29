// Whether the machine can run Engineering.
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakePlaywright, fakeTools, runScript, scratch, writeJson } from './helpers.ts';

describe('the check of a machine', () => {
  function machine(broken: string[] = []) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir });
    const bin = join(dir, 'bin');
    fakeTools(bin, broken);
    mkdirSync(join(dir, 'claude'));
    const env = { PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(dir, 'claude') };
    fakePlaywright(bin);
    const settings = { commit_checks: '', final_checks: '', qa_start_command: '', qa_apps: '', qa_login_test: '', qa_users: '', qa_fixtures: '', qa_seed_command: '', qa_ready_path: '/', start_checks: '', required_mcp: '' };
    const run = (commitChecks: string, extra: Record<string, string> = {}, inputs: Record<string, string> = {}) =>
      runScript('check-machine/scripts/check.ts', { ...settings, commit_checks: commitChecks, ...inputs }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { ...env, ...extra } });
    return Object.assign(run, { dir });
  }

  test('a machine that is not ready is said so, naming each problem', () => {
    const result = machine(['codex', 'claude'])('true');
    expect(result.status).not.toBe(0);
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('This machine is not ready for Engineering.');
    expect(result.stderr).toContain("Claude Code is not logged in for the shell a run uses");
    expect(result.stderr).toContain('Codex is not logged in');
    expect(result.stderr).toContain('Claude Code plugins missing');
    expect(result.stderr).toContain('PATH of a run:');
  });

  test('a machine whose logins are missing is said so at once, without trying the check commands', () => {
    const started = Date.now();
    expect(machine(['codex'])('sleep 100').output).toBeNull();
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  test('the commit and final checks run on a clean checkout, and one that fails is a problem', () => {
    const check = machine();
    expect(check('true', {}, { final_checks: 'true' }).output).toEqual({ ready: true });
    const broken = check('pnpm-that-does-not-exist lint');
    expect(broken.output).toBeNull();
    expect(broken.stderr).toContain('This command fails on a clean checkout of the base branch: `pnpm-that-does-not-exist lint`');
    expect(check('true', {}, { final_checks: 'final-that-does-not-exist' }).stderr).toContain('`final-that-does-not-exist`');
    // The message has the end of the output, a file in the run's artifacts all of it.
    const long = check('seq 1 40; exit 1').stderr;
    expect(long).not.toContain('\n25\n');
    expect(long).toContain(`All its output: ${join(check.dir, 'artifacts', 'checks', 'check-1.log')}`);
    expect(readFileSync(join(check.dir, 'artifacts', 'checks', 'check-1.log'), 'utf8')).toStartWith('1\n2\n');
  });

  test('what the checks changed is taken back, or Archon would keep the checkout', () => {
    const check = machine();
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: check.dir, encoding: 'utf8' }).trim();
    writeFileSync(join(check.dir, '.git', 'info', 'exclude'), 'artifacts/\nbin/\nclaude/\n');
    writeFileSync(join(check.dir, 'app.ts'), 'as it was');
    git('add', '-A');
    git('commit', '-qm', 'app');
    expect(check('echo formatted > app.ts; echo x > new.txt; exit 1').output).toBeNull();
    expect(git('status', '--porcelain')).not.toBe('');
    expect(runScript('check-machine/scripts/undo.ts', {}, { artifacts: join(check.dir, 'artifacts'), cwd: check.dir }).output).toEqual({ clean: true });
    expect([git('status', '--porcelain'), readFileSync(join(check.dir, 'app.ts'), 'utf8')]).toEqual(['', 'as it was']);
    // It asks nobody whose changes they are, so Archon has to refuse to run it in a person's checkout.
    const { worktree } = Bun.YAML.parse(readFileSync(join(import.meta.dir, '..', 'workflows', 'check-machine', 'check-machine.yaml'), 'utf8')) as { worktree?: { enabled?: boolean } };
    expect(worktree?.enabled).toBe(true);
  });

  test('start_checks run like the other checks, also a line that named the tasks it was for', () => {
    const check = machine();
    expect(check('', {}, { start_checks: 'true\n/bin/true' }).output).toEqual({ ready: true });
    expect(check('', {}, { start_checks: 'true\n/amplitude|a\\/b/i sign-in-that-does-not-exist' }).stderr).toContain('base branch: `sign-in-that-does-not-exist`');
  });

  test('a server of required_mcp is asked for real: one not connected, or that does not answer, is a problem', () => {
    const check = machine();
    // The person's servers and what `claude` says of them and of a request through them.
    writeJson(join(check.dir, 'claude', '.claude.json'), { mcpServers: { tracker: { type: 'http', url: 'https://tracker.example/mcp' }, docs: { type: 'http', url: 'https://docs.example/mcp' } } });
    const claude = join(check.dir, 'bin', 'claude');
    const fake = readFileSync(claude, 'utf8');
    const says = (answer: string) => writeFileSync(claude, fake.replace('esac', `"mcp list") printf 'tracker: https://tracker.example/mcp (HTTP) - ✔ Connected\\ndocs: https://docs.example/mcp (HTTP) - ✘ Failed to connect\\n';; "-p "*) echo "$@" > ${check.dir}/asked; echo '${answer}';; esac`));
    says('WORKS');
    const setting = { required_mcp: 'tracker: read issue ABC-1' };
    expect(check('', {}, setting).output).toEqual({ ready: true });
    const asked = readFileSync(join(check.dir, 'asked'), 'utf8');
    expect(asked).toContain('which only reads: read issue ABC-1');
    expect(asked).toContain('--allowedTools mcp__tracker');
    expect(check('', {}, { required_mcp: 'docs: list the pages' }).stderr).toContain('The MCP server docs, which required_mcp names, is not connected on this machine');
    // Which servers work is then unknown, not that this one does not.
    writeFileSync(claude, fake.replace('esac', `"mcp list") echo 'not signed in' >&2; exit 1;; esac`));
    expect(check('', {}, setting).stderr).toContain('`claude mcp list`, which says which servers work, failed: not signed in');
    says('FAILED: 401 from the tracker');
    expect(check('', {}, setting).stderr).toContain('The MCP server tracker did not answer the request of required_mcp (“read issue ABC-1”): FAILED: 401 from the tracker');
  });

  test('blind QA that cannot sign in, lacks its files or its browser is a problem', () => {
    const check = machine();
    mkdirSync(join(check.dir, 'fixtures'));
    const login = "await page.fill('#email', process.env.QA_EMAIL);\nawait page.fill('#password', process.env.QA_PASSWORD);";
    const server = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
    const qa = { qa_start_command: server, qa_login_test: login, qa_fixtures: 'fixtures' };
    const refused = check('true', { QA_EMAIL: 'qa@example.com' }, qa);
    expect(refused.stderr).toContain("qa_login_test reads QA_PASSWORD, which the run's environment does not set");
    expect(refused.stderr).toContain('qa_fixtures: fixtures has no files.');
    // A secret read in another form could not be kept from the tester.
    for (const form of ["process.env['QA_EMAIL']", 'process.env.qaEmail', 'const { QA_EMAIL } = process.env']) {
      expect(check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_login_test: `${login}\n${form};` }).stderr).toContain('qa_login_test reads the environment in a form other than process.env.NAME');
    }
    const outside = check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: '../elsewhere, /etc, absent' });
    expect(outside.stderr).toContain('qa_fixtures: ../elsewhere is outside the repository.');
    expect(outside.stderr).toContain('qa_fixtures: /etc is outside the repository.');
    expect(outside.stderr).toContain('qa_fixtures: absent is not a folder of the checkout.');
    mkdirSync(join(check.dir, 'outside', 'pdf'), { recursive: true });
    writeFileSync(join(check.dir, 'outside', 'pdf', 'x.pdf'), 'x');
    symlinkSync(join(check.dir, 'outside'), join(check.dir, 'via-link'));
    expect(check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: 'via-link/pdf' }).output).toEqual({ ready: true });
    symlinkSync('/etc', join(check.dir, 'etc-link'));
    expect(check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: 'etc-link/ssl' }).stderr).toContain('qa_fixtures: etc-link/ssl is outside the repository.');
    symlinkSync('/etc/hostname', join(check.dir, 'fixtures', 'linked'));
    expect(check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, qa).stderr).toContain('qa_fixtures: fixtures has no files.');
    writeFileSync(join(check.dir, 'fixtures', 'one.pdf'), 'pdf');
    // The tester's whole path, walked once: both users signed in, the first fixture added and
    // dropped, a video recorded and cut; nothing left in the checkout.
    // Every lane's accounts sign in; the path is walked in the first lane.
    const users = { ...qa, qa_users: 'qa-owner@example.com, qa-second@example.com\nqa-owner-2@example.com, qa-second-2@example.com' };
    expect(check('true', { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'p' }, users).output).toEqual({ ready: true });
    const project = join(check.dir, 'artifacts', 'qa-runtime', 'tester-check');
    expect(readFileSync(join(project, 'files', 'repo', 'fixtures', 'one.pdf'), 'utf8')).toBe('pdf');
    expect(readFileSync(join(project, '..', 'sign-ins.log'), 'utf8')).toContain('sign-in qa-second-2@example.com\n');
    expect(readFileSync(join(project, 'videos', 'CHECK-desktop.webm'), 'utf8')).toContain('"cursor":true');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: check.dir, encoding: 'utf8' }).split('\n').filter(line => line && !/artifacts|bin|claude|fixtures|outside|via-link|etc-link/.test(line))).toEqual([]);
    const denied = check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p', EW_FAKE_DENY_UPLOAD: '1' }, qa);
    expect(denied.stderr).toContain("Blind QA's tester could not do its work here");
    expect(denied.stderr).toContain("The tester's path broke at browser_file_upload");
    expect(denied.stderr).toContain('outside allowed roots');
    expect(check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_users: 'a, b, c' }).stderr).toContain('qa_users names 3 accounts');
    // The fixture is staged before the seed runs, which may move it.
    expect(check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_seed_command: 'mv fixtures/one.pdf moved.pdf' }).output).toEqual({ ready: true });
    renameSync(join(check.dir, 'moved.pdf'), join(check.dir, 'fixtures', 'one.pdf'));
    expect(check('true', {}, { qa_start_command: 'exit 3' }).stderr).toContain("Blind QA's tester could not do its work here, checked on the way a scenario goes: The apps did not start for the check");
    expect(check('true', {}, { qa_apps: 'web: [unclosed' }).stderr).toContain('The apps did not start for the check (not-configured)');
    // With no fixtures, a file of the check's own.
    expect(check('true', {}, { qa_start_command: server }).output).toEqual({ ready: true });
    expect(check('true', {}, { ...qa, qa_start_command: '' }).output).toEqual({ ready: true });
    // Only the run's tools, bun, git and the system's own: no playwright-mcp.
    const bare = join(check.dir, 'bare');
    fakeTools(bare);
    for (const tool of ['bun', 'git']) symlinkSync(String(Bun.which(tool)), join(bare, tool));
    const missing = check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p', PATH: `${bare}:/usr/bin:/bin` }, qa);
    expect(missing.output).toBeNull();
    expect(missing.stderr).toContain("playwright-mcp, the testers' browser, is not installed on this machine");
  }, 60_000);
});
