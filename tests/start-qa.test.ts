// skills/_shared/start-qa.ts on a real repository with a chat of its own worktree, against stand-ins for GitHub
// and for Archon: which commit is checked, what is refused, and that the chat's checkout is only read.
import { describe, expect, test } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PACK, scratch, writeJson } from './helpers.ts';

const START = resolve(PACK, '..', 'skills', 'elf-qa', 'scripts', 'start-qa.ts');
const LINK = 'https://github.com/me/app/pull/7';
const ARCHON = `#!/usr/bin/env bun
import { appendFileSync, readFileSync } from 'node:fs';
const { projects, runs = [], refuse } = JSON.parse(readFileSync(process.env.FAKE + '/archon.json', 'utf8'));
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE + '/calls', JSON.stringify(args) + '\\n');
const [area, action] = args;
if (area === 'project') console.log(JSON.stringify({ projects }));
else if (action === 'status') console.log(JSON.stringify({ runs: [] }));
else if (args.includes('--item') && action === 'runs') { console.log(JSON.stringify({ ok: false, error: 'not_found' })); process.exit(1); }
else if (action === 'runs') console.log(JSON.stringify({ runs: runs.filter(run => run.status === args[args.indexOf('--status') + 1]) }));
else if (action === 'list') console.log(JSON.stringify({ projects: [] }));
else if (action === 'abandon' && refuse) { console.error(refuse); process.exit(2); }
else if (action === 'run' || action === 'try') console.log(JSON.stringify({ runId: 'run-1', status: 'admitted' }));
`;
const GH = `#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
const { pull } = JSON.parse(readFileSync(process.env.FAKE + '/gh.json', 'utf8'));
const [area] = process.argv.slice(2);
if (area === 'api') console.log('me');
else if (pull) console.log(JSON.stringify(pull));
else { console.error('no pull requests found for branch "feature"'); process.exit(1); }
`;

/** A chat on the branch of pull request 7, whose base branch has moved on since. `pull`: how it differs from an open one of the user's. */
function chat(pull: object | null = {}) {
  const root = realpathSync(scratch());
  const gitIn = (dir: string) => (...args: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  gitIn(root)('init', '-q', '--bare', '-b', 'main', 'origin.git');
  gitIn(root)('clone', '-q', 'origin.git', 'app');
  const [main, dir] = [join(root, 'app'), join(root, 'chat')];
  const commitIn = (at: string) => (file: string) => {
    writeFileSync(join(at, file), file);
    gitIn(at)('add', file);
    gitIn(at)('commit', '-qm', `Add ${file}`);
    return gitIn(at)('rev-parse', 'HEAD');
  };
  const base = commitIn(main)('README.md');
  gitIn(main)('push', '-q', 'origin', 'HEAD:main');
  gitIn(main)('worktree', 'add', '-q', '-b', 'feature', dir);
  commitIn(main)('later.md');
  gitIn(main)('push', '-q', 'origin', 'HEAD:main');
  const push = () => gitIn(dir)('push', '-q', '-f', 'origin', 'HEAD:refs/pull/7/head');
  const head = commitIn(dir)('change.ts');
  push();
  for (const [name, text] of [['archon', ARCHON], ['gh', GH]]) writeFileSync(join(root, name ?? ''), text ?? '', { mode: 0o755 });
  const start = (archon: object = {}, ...args: string[]) => {
    const remote = gitIn(root)('--git-dir=origin.git', 'rev-parse', 'refs/pull/7/head');
    writeJson(join(root, 'gh.json'), { pull: pull && { url: LINK, number: 7, title: 'Add the change', body: 'It adds "it".', state: 'OPEN', author: { login: 'me' }, baseRefName: 'main', headRefOid: remote, ...pull } });
    writeJson(join(root, 'archon.json'), { projects: [{ id: 'project-1', key: 'me/app', path: main, baseBranch: null }], ...archon });
    writeFileSync(join(root, 'calls'), '');
    const at = args[0] === 'main' ? (args.shift(), main) : dir;
    const photo = () => ['HEAD', '--symbolic-full-name HEAD'].map(what => gitIn(at)('rev-parse', ...what.split(' '))).concat(gitIn(at)('status', '--porcelain'), gitIn(main)('worktree', 'list'), gitIn(main)('branch', '--list'));
    const before = photo();
    const done = spawnSync('bun', [START, at, ...args], { encoding: 'utf8', cwd: root, env: { ...process.env, PATH: `${root}:${process.env.PATH}`, FAKE: root, EW_POLL_MS: '1' } });
    expect(photo()).toEqual(before);
    const calls = readFileSync(join(root, 'calls'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line) as string[]);
    const started = calls.find(([, action]) => action === 'run' || action === 'try');
    const inputs = Object.fromEntries((started ?? []).flatMap((arg, at) => (started?.[at - 1] === '--input' ? [[arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]] : [])));
    return { said: done.stderr.trim(), run: done.status === 0 ? JSON.parse(done.stdout) : null, calls, started, inputs, from: started?.[started.indexOf('--from') + 1] };
  };
  return { root, main, dir, base, head, push, start, commit: commitIn(dir), git: gitIn(dir) };
}

describe('the pull request of the current branch', () => {
  test('is checked at the commit of the branch, in a checkout Archon makes and deletes, with what GitHub says of it', () => {
    const { base, head, main, start } = chat();
    const { run, started, inputs } = start({}, '--request', 'check the "cancel" button\n$HOME');
    expect(run).toEqual({ runId: 'run-1', status: 'admitted', repo: main, pr: LINK, commit: head, pushed: true });
    expect(started?.slice(0, 10)).toEqual(['workflow', 'run', '--workflow', 'malinindev/dev-elves:qa', '--project', 'project-1', '--item', 'browser-qa', '--from', head]);
    // With a branch of our own naming Archon would keep the checkout.
    expect(started).not.toContain('--branch');
    expect(inputs).toEqual({ pr: LINK, commit: head, base, pushed: 'true', description: 'Add the change\n\nIt adds "it".', commits: '- Add change.ts', request: 'check the "cancel" button\n$HOME', again: '' });
  });

  test('has the commits nobody pushed in it; when it was pushed from elsewhere since, that is what is checked', () => {
    const { git, head, commit, push, start } = chat();
    const fix = commit('fix.ts');
    const { run, inputs } = start({}, '--again', 'run-0');
    expect([run.commit, run.pushed, inputs.pushed, inputs.again, inputs.commits]).toEqual([fix, false, 'false', 'run-0', '- Add change.ts\n- Add fix.ts']);
    push();
    git('reset', '-q', '--hard', head);
    expect(start().run).toMatchObject({ commit: fix, pushed: true });
    // Rebased here: neither has the other, and the user's branch is what they ask about.
    const other = commit('other.ts');
    expect(start().run).toMatchObject({ commit: other, pushed: false });
  });

  test('is not checked while something is not committed: the testers would not see it', () => {
    const { dir, main, git, start } = chat();
    writeFileSync(join(dir, 'change.ts'), 'not committed');
    writeFileSync(join(dir, 'new file.ts'), 'x');
    expect(start()).toMatchObject({ started: undefined, said: expect.stringContaining('changes that are not committed, and the testers would not see them: change.ts, new file.ts. Commit them') });
    // By its link it is what GitHub has, whatever lies here.
    expect(start({}, LINK).run).toMatchObject({ pushed: true });
    // Of the main checkout too, where a new file is no copy of the main checkout's; another checkout inside it is no file.
    git('worktree', 'add', '-q', '--detach', join(main, 'inside'));
    expect(start({}, 'main').run).not.toBeNull();
    writeFileSync(join(main, 'draft.ts'), 'x');
    expect(start({}, 'main')).toMatchObject({ started: undefined, said: expect.stringContaining('see them: draft.ts. Commit') });
  });

  test('that is missing is said', () => {
    expect(chat(null).start()).toMatchObject({ started: undefined, said: expect.stringContaining('no pull requests found for branch') });
  });
});

describe('by its link', () => {
  test('a pull request is checked as GitHub has it, not as the branch here is', () => {
    const { head, commit, start } = chat();
    commit('fix.ts');
    expect(start({}, LINK).run).toMatchObject({ commit: head, pushed: true });
    expect(start({}, '7')).toMatchObject({ started: undefined, said: expect.stringContaining('Not a link to a pull request: 7') });
  });

  test("somebody else's, one that is closed, or one of another repository is not checked", () => {
    expect(chat({ author: { login: 'them' } }).start({}, LINK)).toMatchObject({ started: undefined, said: expect.stringContaining("is them's. The app starts with the secrets of this machine") });
    expect(chat({ state: 'MERGED' }).start({}, LINK)).toMatchObject({ started: undefined, said: expect.stringContaining('is merged: only an open pull request') });
    expect(chat({ headRefOid: 'f00' }).start({}, LINK)).toMatchObject({ started: undefined, said: expect.stringContaining('is not a checkout of the repository') });
  });
});

test('the checkouts of earlier checks that failed or were cancelled go, but one its chat may still go on with', () => {
  const { root, start } = chat();
  mkdirSync(join(root, 'left'));
  const run = (id: string, status: string, over: object = {}) => ({ id, status, working_path: join(root, 'left'), workflow_name: 'malinindev/dev-elves:qa', completed_at: '2026-01-01T00:00:00Z', ...over });
  const runs = [
    run('a', 'failed'), run('b', 'cancelled'), run('c', 'failed', { working_path: join(root, 'gone') }), run('d', 'completed'), run('e', 'cancelled', { working_path: null }),
    run('f', 'failed', { workflow_name: 'malinindev/dev-elves:engineer' }), run('g', 'failed', { completed_at: new Date().toISOString() }),
  ];
  const abandoned = (archon: object) => {
    const { calls, said, run } = start(archon);
    expect(run).not.toBeNull();
    return { said, ids: calls.filter(([, action]) => action === 'abandon').map(call => call.at(-1)) };
  };
  expect(abandoned({ runs })).toEqual({ said: '', ids: ['a', 'b'] });
  expect(abandoned({ runs: [run('a', 'failed')], refuse: 'the run is held' }).said).toContain('could not be deleted: the run is held');
});

test('a flag that could give the run a checkout with work in it is refused', () => {
  const { start } = chat();
  expect(start({}, '--branch', 'feature')).toMatchObject({ started: undefined, said: 'Not a flag of start-qa.ts: --branch.' });
  expect(start({}, '--no-worktree')).toMatchObject({ started: undefined, said: 'Not a flag of start-qa.ts: --no-worktree.' });
});

test('from a checkout of the pack its own workflow runs, with the settings given', () => {
  const { start } = chat();
  expect(start({}, '--source', '/pack', '--input', 'qa_start_command=true')).toMatchObject({ started: expect.arrayContaining(['try', 'qa', '--source', '/pack']), inputs: { qa_start_command: 'true' } });
});
