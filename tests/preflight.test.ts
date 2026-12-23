// Whether the machine is ready for a run, and what the run's agents get from it.
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakePlaywright, fakeTools, PACK, runScript, scratch, writeJson } from './helpers.ts';

describe('the preflight of a run', () => {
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
    const settings = { commit_checks: '', final_checks: '', publish_gates: '', qa_start_command: '', qa_apps: '', qa_login_test: '', qa_users: '', qa_fixtures: '', qa_seed_command: '', qa_ready_path: '/', verify_command: '', integration_command: '', qa_login: '', start_checks: '', required_mcp: '', task: 'the task', spec: '' };
    const run = (commitChecks: string, extra: Record<string, string> = {}, inputs: Record<string, string> = {}) =>
      runScript('engineer/scripts/preflight.ts', { ...settings, commit_checks: commitChecks, ...inputs }, { artifacts: join(dir, 'artifacts'), cwd: dir, env: { ...env, ...extra } });
    return Object.assign(run, { dir });
  }

  test('a machine that is not ready refuses the run in its first minute, naming each problem', () => {
    const result = machine(['codex', 'claude'])('true');
    expect(result.status).not.toBe(0);
    expect(result.output).toBeNull();
    expect(result.stderr).toContain('The run did not start: this machine is not ready for it.');
    expect(result.stderr).toContain("Claude Code is not logged in for the shell the run's checks use");
    expect(result.stderr).toContain('Codex is not logged in');
    expect(result.stderr).toContain('Claude Code plugins missing');
    expect(result.stderr).toContain('PATH of the run:');
  });

  test('a machine that is not ready refuses at once, without trying the check commands', () => {
    const started = Date.now();
    expect(machine(['codex'])('sleep 100').output).toBeNull();
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  test('a new run tries its commit and final checks on the start commit, and a broken one refuses it', () => {
    const preflight = machine();
    expect(preflight('true', {}, { final_checks: 'true' }).output).toEqual({ ready: true });
    const broken = preflight('pnpm-that-does-not-exist lint');
    expect(broken.output).toBeNull();
    expect(broken.stderr).toContain('This command fails on the commit the run starts from: `pnpm-that-does-not-exist lint`');
    expect(preflight('true', {}, { final_checks: 'final-that-does-not-exist' }).stderr).toContain('`final-that-does-not-exist`');
    // The message has the end of the output, a file in the run's artifacts all of it.
    const long = preflight('seq 1 40; exit 1').stderr;
    expect(long).not.toContain('\n25\n');
    expect(long).toContain(`All its output: ${join(preflight.dir, 'artifacts', 'checks', 'start-1.log')}`);
    expect(readFileSync(join(preflight.dir, 'artifacts', 'checks', 'start-1.log'), 'utf8')).toStartWith('1\n2\n');
  });

  test('a key 0.12.0 retired refuses the run while its replacement is empty', () => {
    const preflight = machine();
    const refused = preflight('', {}, { verify_command: 'pnpm lint', qa_login: 'QA_EMAIL' });
    expect(refused.output).toBeNull();
    expect(refused.stderr).toContain('verify_command is set but does nothing since 0.12.0, and commit_checks, which replaced it, is empty: run /setup-repo, which moves it.');
    expect(refused.stderr).toContain('qa_login is set but does nothing since 0.12.0, and qa_login_test');
    expect(refused.stderr).not.toContain('integration_command');
    expect(preflight('true', {}, { verify_command: 'pnpm lint', integration_command: 'pnpm test', final_checks: 'true' }).output).toEqual({ ready: true });
  });

  test('a gate on the push the settings do not name refuses the run', () => {
    const preflight = machine();
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }] }], PostToolUse: [{ matcher: 'Edit' }] } });
    writeFileSync(join(preflight.dir, '.git', 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const refused = preflight('true');
    expect(refused.output).toBeNull();
    const id = `claude-pretooluse:${createHash('sha256').update('scripts/gate.sh').digest('hex').slice(0, 8)}`;
    expect(refused.stderr).toContain(`a hook publish_gates does not name as ${id} (.claude/settings.json, a PreToolUse command hook)`);
    expect(refused.stderr).toContain('does not name as git-pre-push');
    expect(preflight('true', {}, { publish_gates: `${id}=gate-check, git-pre-push=none`, final_checks: 'true || gate-check --all' }).output).toEqual({ ready: true });
    // An advisory check covers a gate too, and is not tried on the start commit.
    expect(preflight('true', {}, { publish_gates: `${id}=gate-check, git-pre-push=none`, advisory_checks: 'gate-check --all; false' }).output).toEqual({ ready: true });
    // Each gate names the check of final_checks that covers it: one only in commit_checks sees one commit at a time.
    const bare = preflight('true', {}, { publish_gates: `${id},git-pre-push=none` }).stderr;
    expect(bare).toContain(`publish_gates names the gate ${id} without the check that covers it`);
    const perCommit = preflight('true', {}, { publish_gates: `${id}=gate-check,git-pre-push=none`, commit_checks: 'true # gate-check', final_checks: 'true' });
    expect(perCommit.output).toBeNull();
    expect(perCommit.stderr).toContain(`publish_gates says the gate ${id} is covered by "gate-check", which neither final_checks nor advisory_checks runs`);
    // A second hook of a kind already named is a gate of its own.
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }, { type: 'command', command: 'scripts/other.sh' }] }] } });
    const other = `claude-pretooluse:${createHash('sha256').update('GATE_TOKEN=x scripts/other.sh').digest('hex').slice(0, 8)}`;
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'scripts/gate.sh' }, { type: 'command', command: 'GATE_TOKEN=x scripts/other.sh' }] }] } });
    const second = preflight('true', {}, { publish_gates: `${id}=none,git-pre-push=none` }).stderr;
    expect(second).toContain(`as ${other} (.claude/settings.json, a PreToolUse command hook)`);
    // A command may hold a token: it is never shown.
    expect(second).not.toContain('GATE_TOKEN');
    // A hook with no command is named by its settings, which the message does not show: they may hold a token.
    const http = { type: 'http', url: 'https://gate.example/check', headers: { Authorization: 'Bearer s3cret' } };
    writeJson(join(preflight.dir, '.claude', 'settings.json'), { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [http] }] } });
    const httpId = `claude-pretooluse:${createHash('sha256').update(JSON.stringify(http)).digest('hex').slice(0, 8)}`;
    const unnamed = preflight('true', {}, { publish_gates: 'git-pre-push=none' }).stderr;
    expect(unnamed).toContain(`as ${httpId} (.claude/settings.json, a PreToolUse http hook)`);
    expect(unnamed).not.toContain('s3cret');
  });

  test('start_checks run for the tasks they are for, and refuse the run like the other checks', () => {
    const preflight = machine();
    const checks = { start_checks: 'true\n/amplitude|analytics/i sign-in-that-does-not-exist' };
    expect(preflight('', {}, checks).output).toEqual({ ready: true });
    expect(preflight('', {}, { ...checks, task: 'Send an Analytics event' }).stderr).toContain('`sign-in-that-does-not-exist`');
    expect(preflight('', {}, { ...checks, spec: 'R1: the event is in Amplitude' }).stderr).toContain('`sign-in-that-does-not-exist`');
    // A command by its path is no regex; a regex that cannot be read refuses the run, saying which.
    expect(preflight('', {}, { start_checks: '/bin/true' }).output).toEqual({ ready: true });
    expect(preflight('', {}, { start_checks: '/(csv/ true' }).stderr).toContain('start_checks has a line whose regex cannot be read, `/(csv/ true`');
  });

  test('a server of required_mcp is asked for real: one not connected, or that does not answer, refuses the run', () => {
    const preflight = machine();
    // The person's servers and what `claude` says of them and of a request through them.
    writeJson(join(preflight.dir, 'claude', '.claude.json'), { mcpServers: { tracker: { type: 'http', url: 'https://tracker.example/mcp' }, docs: { type: 'http', url: 'https://docs.example/mcp' } } });
    const claude = join(preflight.dir, 'bin', 'claude');
    const fake = readFileSync(claude, 'utf8');
    const says = (answer: string) => writeFileSync(claude, fake.replace('esac', `"mcp list") printf 'tracker: https://tracker.example/mcp (HTTP) - ✔ Connected\\ndocs: https://docs.example/mcp (HTTP) - ✘ Failed to connect\\n';; "-p "*) echo "$@" > ${preflight.dir}/asked; echo '${answer}';; esac`));
    says('WORKS');
    const setting = { required_mcp: 'tracker: read issue ABC-1' };
    expect(preflight('', {}, setting).output).toEqual({ ready: true });
    const asked = readFileSync(join(preflight.dir, 'asked'), 'utf8');
    expect(asked).toContain('which only reads: read issue ABC-1');
    expect(asked).toContain('--allowedTools mcp__tracker');
    expect(preflight('', {}, { required_mcp: 'docs: list the pages' }).stderr).toContain('The MCP server docs, which required_mcp names, is not connected on this machine');
    // Which servers work is then unknown, not that this one does not.
    writeFileSync(claude, fake.replace('esac', `"mcp list") echo 'not signed in' >&2; exit 1;; esac`));
    expect(preflight('', {}, setting).stderr).toContain('`claude mcp list` failed, which says which servers work (not signed in)');
    says('FAILED: 401 from the tracker');
    expect(preflight('', {}, setting).stderr).toContain('The MCP server tracker did not answer the request of required_mcp (“read issue ABC-1”): FAILED: 401 from the tracker');
  });

  test('blind QA that cannot sign in, lacks its files or its browser refuses the run', () => {
    const preflight = machine();
    mkdirSync(join(preflight.dir, 'fixtures'));
    const login = "await page.fill('#email', process.env.QA_EMAIL);\nawait page.fill('#password', process.env.QA_PASSWORD);";
    const server = `bun -e 'Bun.serve({ port: Number(process.env.PORT), fetch: () => new Response("ok") })'`;
    const qa = { qa_start_command: server, qa_login_test: login, qa_fixtures: 'fixtures' };
    const refused = preflight('true', { QA_EMAIL: 'qa@example.com' }, qa);
    expect(refused.stderr).toContain("qa_login_test reads QA_PASSWORD, which the run's environment does not set");
    expect(refused.stderr).toContain('qa_fixtures: fixtures has no files.');
    // A secret read in another form could not be kept from the tester.
    for (const form of ["process.env['QA_EMAIL']", 'process.env.qaEmail', 'const { QA_EMAIL } = process.env']) {
      expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_login_test: `${login}\n${form};` }).stderr).toContain('qa_login_test reads the environment in a form other than process.env.NAME');
    }
    const outside = preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: '../elsewhere, /etc, absent' });
    expect(outside.stderr).toContain('qa_fixtures: ../elsewhere is outside the repository.');
    expect(outside.stderr).toContain('qa_fixtures: /etc is outside the repository.');
    expect(outside.stderr).toContain('qa_fixtures: absent is not a folder of the checkout.');
    mkdirSync(join(preflight.dir, 'outside', 'pdf'), { recursive: true });
    writeFileSync(join(preflight.dir, 'outside', 'pdf', 'x.pdf'), 'x');
    symlinkSync(join(preflight.dir, 'outside'), join(preflight.dir, 'via-link'));
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: 'via-link/pdf' }).output).toEqual({ ready: true });
    symlinkSync('/etc', join(preflight.dir, 'etc-link'));
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_fixtures: 'etc-link/ssl' }).stderr).toContain('qa_fixtures: etc-link/ssl is outside the repository.');
    symlinkSync('/etc/hostname', join(preflight.dir, 'fixtures', 'linked'));
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, qa).stderr).toContain('qa_fixtures: fixtures has no files.');
    writeFileSync(join(preflight.dir, 'fixtures', 'one.pdf'), 'pdf');
    // The tester's whole path, walked once: both users signed in, the first fixture added from the
    // QA project, a test written there and replayed; nothing left in the checkout.
    // Every lane's accounts sign in; the path is walked in the first lane.
    const users = { ...qa, qa_users: 'qa-owner@example.com, qa-second@example.com\nqa-owner-2@example.com, qa-second-2@example.com' };
    expect(preflight('true', { QA_EMAIL: 'qa@example.com', QA_PASSWORD: 'p' }, users).output).toEqual({ ready: true });
    const project = join(preflight.dir, 'artifacts', 'qa-runtime', 'tester-check');
    expect(readFileSync(join(project, 'files', 'repo', 'fixtures', 'one.pdf'), 'utf8')).toBe('pdf');
    expect(readFileSync(join(project, 'runs.log'), 'utf8')).toBe('sign-in qa-owner@example.com\nsign-in qa-second@example.com\nsign-in qa-owner-2@example.com\nsign-in qa-second-2@example.com\ntests/ew-tester-check.spec.ts\n');
    expect(readFileSync(join(project, 'tests', 'ew-tester-check.spec.ts'), 'utf8')).toContain('secondPage');
    expect(JSON.parse(readFileSync(join(project, 'test-env.json'), 'utf8')).second).toEndWith('lane-1-second.json');
    expect(existsSync(join(preflight.dir, 'artifacts', 'qa-runtime', 'apps.json'))).toBe(false);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: preflight.dir, encoding: 'utf8' }).split('\n').filter(line => line && !/artifacts|bin|claude|fixtures|outside|via-link|etc-link/.test(line))).toEqual([]);
    const denied = preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p', EW_FAKE_DENY_UPLOAD: '1' }, qa);
    expect(denied.stderr).toContain("Blind QA's tester could not do its work here");
    expect(denied.stderr).toContain('adding a file (browser_file_upload)');
    expect(denied.stderr).toContain('outside allowed roots');
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_users: 'a, b, c' }).stderr).toContain('qa_users names 3 accounts');
    // The fixture is staged before the seed runs, which may move it.
    expect(preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p' }, { ...qa, qa_seed_command: 'mv fixtures/one.pdf moved.pdf' }).output).toEqual({ ready: true });
    renameSync(join(preflight.dir, 'moved.pdf'), join(preflight.dir, 'fixtures', 'one.pdf'));
    expect(preflight('true', {}, { qa_start_command: 'exit 3' }).stderr).toContain("Blind QA's tester could not do its work here, checked on the way a scenario goes: The apps did not start for the check");
    expect(preflight('true', {}, { qa_apps: 'web: [unclosed' }).stderr).toContain('The apps did not start for the check (not-configured)');
    // With no fixtures, a file of the check's own.
    expect(preflight('true', {}, { qa_start_command: server }).output).toEqual({ ready: true });
    expect(preflight('true', {}, { ...qa, qa_start_command: '' }).output).toEqual({ ready: true });
    // Only the run's tools, bun, git and the system's own: no playwright-mcp.
    const bare = join(preflight.dir, 'bare');
    fakeTools(bare);
    for (const tool of ['bun', 'git']) symlinkSync(String(Bun.which(tool)), join(bare, tool));
    const missing = preflight('true', { QA_EMAIL: 'q', QA_PASSWORD: 'p', PATH: `${bare}:/usr/bin:/bin` }, qa);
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
