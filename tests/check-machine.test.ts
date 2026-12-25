// Whether the machine can run Engineering, and what a run's agents get from it.
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakePlaywright, fakeTools, PACK, runScript, scratch, writeJson } from './helpers.ts';

describe('the check of a machine', () => {
  function machine(broken: string[] = []) {
    const dir = scratch();
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'base'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 't@t'], { cwd: dir });
    const bin = join(dir, 'bin');
    fakeTools(bin, broken);
    mkdirSync(join(dir, 'claude'));
    const env = { PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: join(dir, 'claude'), EW_MCP_WAIT_MS: '0', EW_POLL_MS: '10' };
    fakePlaywright(bin);
    const settings = { commit_checks: '', final_checks: '', publish_gates: '', qa_start_command: '', qa_apps: '', qa_login_test: '', qa_users: '', qa_fixtures: '', qa_seed_command: '', qa_ready_path: '/', verify_command: '', integration_command: '', qa_login: '', start_checks: '', required_mcp: '' };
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

  test('a key 0.12.0 retired is a problem while its replacement is empty', () => {
    const check = machine();
    const refused = check('', {}, { verify_command: 'pnpm lint', qa_login: 'QA_EMAIL' });
    expect(refused.output).toBeNull();
    expect(refused.stderr).toContain('verify_command is set but does nothing since 0.12.0, and commit_checks, which replaced it, is empty: run /elf-setup-repo, which moves it.');
    expect(refused.stderr).toContain('qa_login is set but does nothing since 0.12.0, and qa_login_test');
    expect(refused.stderr).not.toContain('integration_command');
    expect(check('true', {}, { verify_command: 'pnpm lint', integration_command: 'pnpm test', final_checks: 'true' }).output).toEqual({ ready: true });
  });

  test('a gate on the push the settings do not name is a problem', () => {
    const check = machine();
    writeJson(join(check.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }] }], PostToolUse: [{ matcher: 'Edit' }] } });
    writeFileSync(join(check.dir, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const refused = check('true');
    expect(refused.output).toBeNull();
    const id = `claude-pretooluse:${createHash('sha256').update('scripts/gate.sh').digest('hex').slice(0, 8)}`;
    expect(refused.stderr).toContain(`a hook publish_gates does not name as ${id} (.claude/settings.json, a PreToolUse command hook)`);
    expect(refused.stderr).toContain('does not name as git-pre-push');
    expect(check('true', {}, { publish_gates: `${id}=gate-check, git-pre-push=none`, final_checks: 'true || gate-check --all' }).output).toEqual({ ready: true });
    // An advisory check covers a gate too, and is not tried here.
    expect(check('true', {}, { publish_gates: `${id}=gate-check, git-pre-push=none`, advisory_checks: 'gate-check --all; false' }).output).toEqual({ ready: true });
    // Each gate names the check of final_checks that covers it: one only in commit_checks runs after a fix alone.
    const bare = check('true', {}, { publish_gates: `${id},git-pre-push=none` }).stderr;
    expect(bare).toContain(`publish_gates names the gate ${id} without the check that covers it`);
    const perCommit = check('true', {}, { publish_gates: `${id}=gate-check,git-pre-push=none`, commit_checks: 'true # gate-check', final_checks: 'true' });
    expect(perCommit.output).toBeNull();
    expect(perCommit.stderr).toContain(`publish_gates says the gate ${id} is covered by "gate-check", which neither final_checks nor advisory_checks runs`);
    // A second hook of a kind already named is a gate of its own.
    writeJson(join(check.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }, { type: 'command', command: 'scripts/other.sh' }] }] } });
    const other = `claude-pretooluse:${createHash('sha256').update('GATE_TOKEN=x scripts/other.sh').digest('hex').slice(0, 8)}`;
    writeJson(join(check.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }, { type: 'command', command: 'GATE_TOKEN=x scripts/other.sh' }] }] } });
    const second = check('true', {}, { publish_gates: `${id}=none,git-pre-push=none` }).stderr;
    expect(second).toContain(`as ${other} (.claude/settings.json, a PreToolUse command hook)`);
    // A command may hold a token: it is never shown.
    expect(second).not.toContain('GATE_TOKEN');
    // A hook with no command is named by its settings, which the message does not show: they may hold a token.
    const http = { type: 'http', url: 'https://gate.example/check', headers: { Authorization: 'Bearer s3cret' } };
    writeJson(join(check.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [http] }] } });
    const httpId = `claude-pretooluse:${createHash('sha256').update(JSON.stringify(http)).digest('hex').slice(0, 8)}`;
    const unnamed = check('true', {}, { publish_gates: 'git-pre-push=none' }).stderr;
    expect(unnamed).toContain(`as ${httpId} (.claude/settings.json, a PreToolUse http hook)`);
    expect(unnamed).not.toContain('s3cret');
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
    expect(check('', {}, setting).stderr).toContain('`claude mcp list` failed, which says which servers work (not signed in)');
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
    expect(readFileSync(join(project, '..', 'sign-ins.log'), 'utf8')).toEndWith('sign-in qa-owner@example.com\nsign-in qa-second@example.com\nsign-in qa-owner-2@example.com\nsign-in qa-second-2@example.com\n');
    expect(readFileSync(join(project, 'videos', 'CHECK-desktop.webm'), 'utf8')).toContain('"cursor":true');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: check.dir, encoding: 'utf8' }).split('\n').filter(line => line && !/artifacts|bin|claude|fixtures|outside|via-link|etc-link/.test(line))).toEqual([]);
    const denied = check('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p', EW_FAKE_DENY_UPLOAD: '1' }, qa);
    expect(denied.stderr).toContain("Blind QA's tester could not do its work here");
    expect(denied.stderr).toContain('adding a file (browser_file_upload)');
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
    expect(missing.stderr).toContain('playwright-mcp, and the Playwright test runner it brings, is not installed on this machine');
  }, 60_000);
});

describe('MCP servers of the agent steps', () => {
  test('those Claude Code reaches now, and a browser; never a secret on disk, nothing for git', () => {
    const dir = scratch();
    const config = join(dir, 'claude');
    const plugin = (name: string, servers: unknown) => {
      writeJson(join(config, 'skills', name, '.claude-plugin', 'plugin.json'), { name });
      writeJson(join(config, 'skills', name, '.mcp.json'), { mcpServers: servers });
    };
    plugin('Linear', { linear: { type: 'http', url: '${HUB_URL}/linear', headers: { Authorization: 'Bearer ${HUB_TOKEN}' } } });
    plugin('Slack', { slack: { type: 'http', url: 'https://slack.example' } });
    plugin('Local', { tool: { command: '${CLAUDE_PLUGIN_ROOT}/run.sh', args: ['serve'] } });
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'playwright-mcp'), '#!/bin/sh\n', { mode: 0o755 });
    // It checks no local server in a folder the person has not trusted, so it is asked at home.
    writeFileSync(join(bin, 'claude'), `#!/bin/sh
[ "$PWD" = "$HOME" ] || exit 1
echo 'Checking MCP server health…'
echo 'plugin:Linear:linear: https://hub.example/linear (HTTP) - ✔ Connected'
echo 'plugin:Slack:slack: https://slack.example (HTTP) - ! Needs authentication'
echo 'plugin:Local:tool: run.sh serve - ✔ Connected'
`, { mode: 0o755 });
    execFileSync('git', ['init', '-q'], { cwd: dir });
    const home = scratch();
    const env = { PATH: `${bin}:${process.env.PATH}`, HOME: home, CLAUDE_CONFIG_DIR: config, HUB_URL: 'https://hub.example', HUB_TOKEN: 'secret-token' };
    const started = runScript('discovery/scripts/start.ts', {}, { artifacts: join(dir, 'artifacts'), cwd: dir, env });
    const written = readFileSync(join(dir, '.ew-mcp.json'), 'utf8');
    const servers = JSON.parse(written).mcpServers;
    expect(Object.keys(servers).sort()).toEqual(['playwright', 'plugin:Linear:linear', 'plugin:Local:tool']);
    // Behind the bridge, which connects whatever the server does; Archon fills in the variables.
    const bridge = join(PACK, '.shared', 'mcp-bridge.ts');
    expect(servers['plugin:Linear:linear']).toEqual({ command: process.execPath, args: ['--no-env-file', '--config=/dev/null', bridge, 'plugin:Linear:linear'], env: { EW_MCP_URL: '${HUB_URL}/linear', EW_MCP_HEADER_0: 'Authorization: Bearer ${HUB_TOKEN}' } });
    expect(servers['plugin:Local:tool'].args).toEqual(['--no-env-file', '--config=/dev/null', bridge, 'plugin:Local:tool', join(config, 'skills', 'Local', 'run.sh'), 'serve']);
    expect(written).not.toContain('secret-token');
    expect(started.stderr).toContain('plugin:Slack:slack');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' })).not.toContain('.ew-mcp.json');
  });

  test('a server the task links to is waited for, and kept when it stays down; any other is left out at once', () => {
    const run = (task: string, upFrom: number, type = 'http') => {
      const dir = scratch();
      const config = join(dir, 'claude');
      for (const name of ['figma', 'slack']) {
        writeJson(join(config, 'skills', name, '.claude-plugin', 'plugin.json'), { name });
        writeJson(join(config, 'skills', name, '.mcp.json'), { mcpServers: { [name]: { type, url: 'http://127.0.0.1:9' } } });
      }
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      writeFileSync(join(bin, 'claude'), `#!/bin/sh
echo asked >> "${dir}/asked"
[ "$(wc -l < "${dir}/asked")" -ge ${upFrom} ] && state='✔ Connected' || state='✗ Failed to connect'
echo "plugin:figma:figma: http://127.0.0.1:9 (HTTP) - $state"
echo 'plugin:slack:slack: http://127.0.0.1:9 (HTTP) - ✗ Failed to connect'
`, { mode: 0o755 });
      execFileSync('git', ['init', '-q'], { cwd: dir });
      const env = { PATH: `${bin}:${process.env.PATH}`, CLAUDE_CONFIG_DIR: config, EW_POLL_MS: '10', EW_MCP_WAIT_MS: '400' };
      const { stderr } = runScript('discovery/scripts/start.ts', { task }, { artifacts: join(dir, 'artifacts'), cwd: dir, env });
      const asked = readFileSync(join(dir, 'asked'), 'utf8').trim().split('\n').length;
      return { stderr, asked, servers: Object.keys(JSON.parse(readFileSync(join(dir, '.ew-mcp.json'), 'utf8')).mcpServers).filter(name => name !== 'playwright') };
    };
    const linked = 'Build https://www.figma.com/design/1';
    expect(run(linked, 3)).toMatchObject({ asked: 3, servers: ['plugin:figma:figma'] });
    const down = run(linked, 10_000);
    expect(down.servers).toEqual(['plugin:figma:figma']);
    expect(down.stderr).toContain('The task needs plugin:figma:figma: the steps go on trying to reach it.');
    // Without the bridge it would fail the step.
    expect(run(linked, 10_000, 'sse').servers).toEqual([]);
    expect(run('Fix the total', 10_000)).toMatchObject({ asked: 1, servers: [] });
  }, 30_000);
});
