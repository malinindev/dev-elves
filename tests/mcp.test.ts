// The MCP servers an agent's step gets: .shared/scripts/servers.ts with a stand-in for `claude mcp list`.
import { describe, expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { linked } from '../workflows/.shared/mcp.ts';
import { runScript, scratch, writeJson } from './helpers.ts';

const HTTP = 'http://127.0.0.1:9';
/** A machine whose Claude Code has these servers; `states` is what it says of them, from the n-th time it is asked on. */
function machine(servers: Record<string, object>, states: Record<string, string>[], needed: { linked?: string[]; planned?: string[]; required?: string } = {}) {
  const dir = scratch();
  const artifacts = join(dir, 'artifacts');
  writeJson(join(dir, 'claude', '.claude.json'), { mcpServers: servers });
  if (needed.linked) writeJson(join(artifacts, 'mcp-linked.json'), needed.linked);
  if (needed.planned) writeJson(join(artifacts, 'plan', 'mcp.json'), needed.planned);
  mkdirSync(join(dir, 'bin'));
  states.forEach((state, at) => writeFileSync(join(dir, `says-${at + 1}`), Object.entries(state).map(([name, said]) => `${name}: ${HTTP} (HTTP) - ${said}\n`).join('')));
  // It checks no local server in a folder the person has not trusted, so it is asked at home.
  writeFileSync(join(dir, 'bin', 'claude'), `#!/bin/sh
[ "$PWD" = "$HOME" ] || exit 1
echo asked >> "${dir}/asked"
n=$(wc -l < "${dir}/asked"); [ "$n" -le ${states.length} ] || n=${states.length}
cat "${dir}/says-$((n))"
`, { mode: 0o755 });
  writeFileSync(join(dir, 'bin', 'playwright-mcp'), '#!/bin/sh\n', { mode: 0o755 });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const ask = (answered = '', mayAsk = true) => {
    writeFileSync(join(dir, 'asked'), '');
    const env = { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, HOME: scratch(), CLAUDE_CONFIG_DIR: join(dir, 'claude'), HUB_URL: 'https://hub.example', HUB_TOKEN: 'secret-token', EW_POLL_MS: '10', EW_MCP_WAIT_MS: '300' };
    const { output, stderr } = runScript('.shared/scripts/servers.ts', { answered, may_ask: String(mayAsk), required_mcp: needed.required ?? '' }, { artifacts, cwd: dir, env });
    const file = join(dir, '.ew-mcp.json');
    const text = existsSync(file) ? readFileSync(file, 'utf8') : '{}';
    return { question: output?.question, stderr, text, given: (JSON.parse(text).mcpServers ?? {}) as Record<string, object>, asked: readFileSync(join(dir, 'asked'), 'utf8').split('\n').length - 1 };
  };
  return Object.assign(ask, { dir });
}
const [UP, DOWN, SIGN_IN] = ['✔ Connected', '✗ Failed to connect', '! Needs authentication'];
const server = { type: 'http', url: HTTP };

describe('the servers of a step', () => {
  test('are those Claude Code reaches now, as they are declared, and a browser; never a secret on disk, nothing for git', () => {
    const run = machine({}, [{ 'plugin:Linear:linear': UP, 'plugin:Slack:slack': SIGN_IN, 'plugin:Local:tool': UP }]);
    const plugin = (name: string, servers: object) => {
      writeJson(join(run.dir, 'claude', 'skills', name, '.claude-plugin', 'plugin.json'), { name });
      writeJson(join(run.dir, 'claude', 'skills', name, '.mcp.json'), { mcpServers: servers });
    };
    const headers = { Authorization: 'Bearer ${HUB_TOKEN}' };
    plugin('Linear', { linear: { type: 'http', url: '${HUB_URL}/linear', headers } });
    plugin('Slack', { slack: server });
    plugin('Local', { tool: { command: '${CLAUDE_PLUGIN_ROOT}/run.sh', args: ['serve'] } });
    const { question, given, text } = run();
    expect(question).toBe('');
    // Archon fills in the variables of headers itself, and none of an address.
    expect(given).toEqual({
      'plugin:Linear:linear': { type: 'http', url: 'https://hub.example/linear', headers },
      'plugin:Local:tool': { command: join(run.dir, 'claude', 'skills', 'Local', 'run.sh'), args: ['serve'] },
      playwright: { command: join(run.dir, 'bin', 'playwright-mcp'), args: ['--headless', '--isolated', '--output-dir', join(run.dir, 'artifacts', 'browser')] },
    });
    expect(text).not.toContain('secret-token');
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: run.dir, encoding: 'utf8' })).not.toContain('.ew-mcp.json');
  });
  test('lack one nothing needs while it does not answer, at once, and have it again when it does', () => {
    const run = machine({ figma: server, slack: server }, [{ figma: UP, slack: DOWN }]);
    expect(run()).toMatchObject({ question: '', asked: 1, given: { figma: server } });
    expect(Object.keys(run().given)).not.toContain('slack');
    writeFileSync(join(run.dir, 'says-1'), `slack: ${HTTP} (HTTP) - ${UP}\n`);
    expect(Object.keys(run().given)).toEqual(['slack', 'playwright']);
  });
});

describe('a needed server that does not answer', () => {
  test('is waited for, whether the task, the plan or the settings need it', () => {
    for (const needed of [{ linked: ['plugin:figma:figma'] }, { planned: ['figma'] }, { required: 'figma: read a file' }]) {
      const name = needed.linked ? 'plugin:figma:figma' : 'figma';
      const run = machine({ [name]: server }, [{ [name]: DOWN }, { [name]: DOWN }, { [name]: UP }], needed);
      expect(run()).toMatchObject({ question: '', asked: 3, given: { [name]: server } });
    }
  });
  test('is asked about once the wait is over; the run stops instead where it may not ask', () => {
    const run = machine({ figma: server }, [{ figma: DOWN }], { planned: ['figma'] });
    const { question, asked } = run();
    expect(question).toContain('they do not answer: figma.');
    expect(asked).toBeGreaterThan(1);
    const stopped = run('', false);
    expect(stopped.question).toBeUndefined();
    expect(stopped.stderr).toContain('they do not answer: figma.');
    // The person says it works, and it does not: asked again.
    expect(run('continue').question).toContain('figma');
  });
  test('and asks for a sign-in is asked about at once: waiting signs nobody in', () => {
    const run = machine({ figma: server }, [{ figma: SIGN_IN }], { planned: ['figma'] });
    expect(run()).toMatchObject({ asked: 1, question: expect.stringContaining('they ask for a sign-in: figma. Sign in on the machine of this run: `claude`, then `/mcp`.') });
  });
  test('is not asked about again once a person let the run go on without it, and another one is', () => {
    const run = machine({ figma: server, slack: server }, [{ figma: DOWN, slack: UP }], { planned: ['figma', 'slack'] });
    run();
    expect(run('without')).toMatchObject({ question: '', given: { slack: server } });
    expect(run()).toMatchObject({ question: '', asked: 1 });
    writeFileSync(join(run.dir, 'says-1'), `figma: ${HTTP} (HTTP) - ${DOWN}\nslack: ${HTTP} (HTTP) - ${DOWN}\n`);
    expect(run().question).toContain('they do not answer: slack.');
  });
  test('is said with why nobody knows, when Claude Code cannot say which servers work', () => {
    const run = machine({ figma: server }, [{ figma: UP }], { planned: ['figma'] });
    writeFileSync(join(run.dir, 'bin', 'claude'), `#!/bin/sh\necho x >> "${run.dir}/asked"\necho 'not logged in' >&2; exit 1\n`, { mode: 0o755 });
    expect(run().question).toContain('`claude mcp list`, which says which servers work, failed: not logged in');
  });
  test('nothing is checked when no question was asked', () => {
    expect(machine({ figma: server }, [{ figma: DOWN }], { planned: ['figma'] })('not-asked', false)).toMatchObject({ question: '', asked: 0 });
  });
});

test('the task needs the servers whose sites it links to', () => {
  const servers = ['plugin:figma:figma', 'plugin:Notion:notion', 'plugin:linear:linear', 'context7'];
  expect(linked('Build https://www.figma.com/design/abc?node-id=1, see (https://app.notion.com/p/x). Not context7.', servers)).toEqual(['plugin:figma:figma', 'plugin:Notion:notion']);
  expect(linked('Rename figma.ts', servers)).toEqual([]);
});
