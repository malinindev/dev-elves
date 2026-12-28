// Whether this machine can run Engineering for this repository, all at once and without starting a
// task: the tools and their logins, the project's check commands on a clean checkout, the MCP servers
// its tasks need, the gates a push passes (git hooks, Claude Code and Codex hooks), which the settings
// must name, and blind QA's whole way, from the apps' start and the sign-in to a cut video.
// /elf-setup-repo runs it once per machine. Every tool is called the way a run calls it: the check
// commands and `claude` through `bash -c`, not a login shell, which could put another `claude` first
// on PATH.
import { execFile, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { emit, input, packDir, refuse } from 'archon:script';
import { loginProblem, playwrightDir, qaUsers } from '../../.shared/qa-app.ts';
import { MCP_FILE, stepServers, writeStepMcp } from '../../.shared/mcp.ts';
import { paced } from '../../.shared/pace.ts';
import { fixtureFiles } from '../../.shared/qa-env.ts';
import { testerPathProblem } from '../../.shared/qa-tester-check.ts';

// The check commands run side by side to their end. One still running after this is stopped with all
// it started and passes: it resolved its tools. Diff-based checks see no change here and end sooner.
const TRIAL_MS = paced('EW_TRIAL_MS', 10 * 60_000);
const PLUGINS = ['compound-engineering@dev-elves', 'revmux@dev-elves'];
const GIT_MIN = [2, 40];

type Ran = { ok: boolean; stdout: string; out: string };
/** A command's result, `ok` on exit 0, within `timeout`; the probes of the machine run side by side. */
const probe = (command: string, args: string[], timeout = 15_000): Promise<Ran> =>
  new Promise(resolve => {
    execFile(command, args, { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      const out = `${stdout ?? ''}${stderr ?? ''}${error && !('code' in error && typeof error.code === 'number') ? `\n${error.message}` : ''}`.trim();
      resolve({ ok: !error, stdout: stdout ?? '', out });
    });
  });
const tail = (text: string) => text.split('\n').slice(-15).join('\n');
const json = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/** A check command run for TRIAL_MS at most: '' when it passed or was still running, else all its output. */
function trial(command: string): Promise<string> {
  return new Promise(resolve => {
    const child = spawn('bash', ['-c', command], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', chunk => (out += chunk));
    child.stderr.on('data', chunk => (out += chunk));
    const timer = setTimeout(() => {
      // Our own stop, so it passes; the whole process group goes, whatever the command started.
      child.removeAllListeners('close');
      try {
        process.kill(-(child.pid ?? 0), 'SIGKILL');
      } catch {}
      resolve('');
    }, TRIAL_MS);
    child.on('error', error => {
      clearTimeout(timer);
      resolve(error.message);
    });
    child.on('close', code => {
      clearTimeout(timer);
      resolve(code === 0 ? '' : out.trim() || `exit ${code}`);
    });
  });
}

/** What the tools and logins of this machine lack, one line each. */
export async function machineProblems(): Promise<string[]> {
  const problems: string[] = [];
  // At most 15 s each, all at once.
  const [gitVersion, head, email, gh, claude, codex, revmux, plugins] = await Promise.all([
    probe('git', ['--version']),
    probe('git', ['rev-parse', 'HEAD']),
    probe('git', ['config', 'user.email']),
    probe('gh', ['auth', 'status']),
    probe('bash', ['-c', 'claude auth status --json']),
    probe('codex', ['login', 'status']),
    probe('revmux', ['--version']),
    probe('bash', ['-c', 'claude plugin list --json']),
  ]);
  const version = /(\d+)\.(\d+)/.exec(gitVersion.stdout)?.slice(1).map(Number) ?? [0, 0];
  if (version[0] < GIT_MIN[0] || (version[0] === GIT_MIN[0] && version[1] < GIT_MIN[1])) problems.push(`git ${GIT_MIN.join('.')} or newer is needed, found ${version.join('.')}.`);
  if (!head.ok) problems.push('git cannot read the checkout: `git rev-parse HEAD` fails.');
  if (!email.stdout.trim()) problems.push('git has no commit identity: set `git config --global user.name` and `user.email`.');
  if (!gh.ok) problems.push(`GitHub CLI is not logged in: \`gh auth status\` says: ${tail(gh.out)}. Run \`gh auth login\`.`);
  if (!(claude.ok && json<{ loggedIn?: boolean }>(claude.stdout, {}).loggedIn === true)) {
    problems.push(`Claude Code is not logged in for the shell a run uses: \`bash -c 'claude auth status --json'\` says: ${tail(claude.out) || 'nothing'}. Log in with \`claude\` (/login), or put the logged-in \`claude\` first on PATH.`);
  }
  if (!codex.ok) problems.push(`Codex is not logged in: \`codex login status\` says: ${tail(codex.out) || 'nothing'}. Run \`codex login\`.`);
  if (!revmux.ok) problems.push(`revmux is missing or broken: \`revmux --version\` says: ${tail(revmux.out) || 'nothing'}. Run toolchain/setup.sh.`);
  // Installed is enough: Archon turns a plugin on for the steps that name it, also one the user has off.
  const installed = json<{ id: string }[]>(plugins.stdout, []).map(p => p.id);
  const missing = PLUGINS.filter(p => !installed.includes(p));
  if (missing.length) problems.push(`Claude Code plugins missing: ${missing.join(', ')}. Run toolchain/setup.sh.`);
  return problems;
}

type Hook = { matcher?: string; hooks?: Record<string, unknown>[] };
/** Whether a hook entry runs before the agent's shell tool (`Bash` in Claude Code and Codex). */
const onShell = (entry: Hook) => {
  if (!entry.matcher || entry.matcher === '*') return true;
  try {
    return new RegExp(entry.matcher).test('Bash');
  } catch {
    return entry.matcher === 'Bash';
  }
};

type Gate = { id: string; where: string };
/**
 * The gates a push from this checkout passes, each with where it is set. A git hook is named by
 * its kind (`git-pre-push`); a hook of Claude Code or Codex by its kind and its command, as the
 * first 8 characters of the command's SHA-256 (`claude-pretooluse:1a2b3c4d`), so a second hook of
 * the same kind, or a changed command, is a gate the settings do not cover yet.
 */
export function publishGates(root = '.'): Gate[] {
  const gates: Gate[] = [];
  const hooks = spawnSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: root, encoding: 'utf8' }).stdout.trim();
  for (const hook of ['pre-commit', 'pre-push']) {
    const file = resolve(root, hooks, hook);
    if (hooks && existsSync(file) && (statSync(file).mode & 0o111) !== 0) gates.push({ id: `git-${hook}`, where: file });
  }
  const configs = [['claude-pretooluse', '.claude/settings.json'], ['claude-pretooluse', '.claude/settings.local.json'], ['codex-pretooluse', '.codex/hooks.json']];
  for (const [kind, file] of configs) {
    const path = resolve(root, file);
    const entries = existsSync(path) ? json<{ hooks?: { PreToolUse?: Hook[] } }>(readFileSync(path, 'utf8'), {}).hooks?.PreToolUse ?? [] : [];
    // A hook that runs no command (one that calls a URL, say) is named by all it is set with. A
    // hook is shown by its type and id alone: its command or settings may hold a token.
    for (const hook of entries.filter(onShell).flatMap(entry => entry.hooks ?? [])) {
      const command = typeof hook.command === 'string' ? hook.command : '';
      const id = createHash('sha256').update(command || JSON.stringify(hook)).digest('hex').slice(0, 8);
      gates.push({ id: `${kind}:${id}`, where: `${file}, a PreToolUse ${String(hook.type ?? 'command-less')} hook` });
    }
  }
  return gates;
}

/**
 * What keeps the push gates from being met before the push, one line each: a gate publish_gates
 * does not name, or names without the check of final_checks or advisory_checks that covers it
 * (`id=<words of that check>`, or `id=none` for a gate that stops nothing). Those read the whole
 * branch, as a gate on the push does; one only in commit_checks runs after a fix alone.
 */
export function gateProblems(listed: string, branchChecks: string, root = '.'): string[] {
  const named = new Map(
    listed
      .split(',')
      .map(entry => entry.trim())
      .filter(Boolean)
      .map(entry => [entry.split('=')[0].trim(), entry.includes('=') ? entry.slice(entry.indexOf('=') + 1).trim() : ''] as const),
  );
  return publishGates(root).flatMap(gate => {
    const check = named.get(gate.id);
    if (check === undefined) return [`The repository gates pushes with a hook publish_gates does not name as ${gate.id} (${gate.where}): run /elf-setup-repo, which folds its check into final_checks, so the final check catches what it would refuse at the push.`];
    if (!check) return [`publish_gates names the gate ${gate.id} without the check that covers it: write it as ${gate.id}=<words of the final_checks command that runs its check over the whole branch>, or ${gate.id}=none when its script stops nothing (/elf-setup-repo does this).`];
    if (check === 'none' || branchChecks.includes(check)) return [];
    return [`publish_gates says the gate ${gate.id} is covered by "${check}", which neither final_checks nor advisory_checks runs: put that check into final_checks, over the whole branch as the gate reads it (commit_checks runs only after a fix), or run /elf-setup-repo.`];
  });
}

/** What blind QA lacks to run, sign in and add files, one line each; nothing when QA is not set up. */
export function qaProblems(env: NodeJS.ProcessEnv = process.env, root = '.'): string[] {
  if (!input('qa_start_command').trim() && !input('qa_apps').trim()) return [];
  const problems: string[] = [];
  if (!playwrightDir()) problems.push('playwright-mcp, and the Playwright test runner it brings, is not installed on this machine: run toolchain/setup.sh.');
  if (!Bun.which('ffmpeg')) problems.push('ffmpeg, which cuts the pauses out of the QA videos, is not installed on this machine: run toolchain/setup.sh.');
  const login = loginProblem(input('qa_login_test'), env);
  if (login) problems.push(login);
  const users = qaUsers(input('qa_users'));
  if (typeof users === 'string') problems.push(users);
  const folders = input('qa_fixtures').trim();
  problems.push(...fixtureFiles(folders, root).problems.map(problem => `qa_fixtures: ${problem}`));
  return problems;
}

/** Whether the tester's whole path works: every app, for the checkout has no change to pick them by. */
export async function qaTesterPathProblem(): Promise<string> {
  if (!input('qa_start_command').trim() && !input('qa_apps').trim()) return '';
  const settings = {
    apps: input('qa_apps'), command: input('qa_start_command'), ready_path: input('qa_ready_path'), seed: input('qa_seed_command'),
    base: 'HEAD', login: input('qa_login_test'), users: input('qa_users'),
  };
  const [first] = fixtureFiles(input('qa_fixtures').trim()).files;
  const dir = join(process.env.ARTIFACTS_DIR ?? '', 'qa-runtime', 'tester-check');
  const problem = await testerPathProblem(settings, first, dir, join(packDir(), '.shared', 'qa-tool-guard.ts'));
  return problem && `Blind QA's tester could not do its work here, checked on the way a scenario goes: ${problem}`;
}

// Keys 0.12.0 retired, each with the one that replaced it.
const RETIRED = [
  ['verify_command', 'commit_checks'],
  ['integration_command', 'final_checks'],
  ['qa_login', 'qa_login_test'],
] as const;

/** A retired key that is set while its replacement is empty: a run would silently skip what it did. */
export function retiredKeyProblems(): string[] {
  return RETIRED.filter(([old, replacement]) => input(old).trim() && !input(replacement).trim()).map(
    ([old, replacement]) => `${old} is set but does nothing since 0.12.0, and ${replacement}, which replaced it, is empty: run /elf-setup-repo, which moves it.`,
  );
}

/** The check commands that fail, each with the end of its output and the file that has all of it. */
export async function failingChecks(commands: string[]): Promise<string[]> {
  const results = await Promise.all(commands.map(trial));
  const logs = join(process.env.ARTIFACTS_DIR ?? '', 'checks');
  return commands.flatMap((command, index) => {
    const out = results[index];
    if (!out) return [];
    const log = join(logs, `check-${index + 1}.log`);
    mkdirSync(logs, { recursive: true });
    writeFileSync(log, `${out}\n`);
    return [`This command fails on a clean checkout of the base branch: \`${command}\`:\n${tail(out)}\nAll its output: ${log}\nFix it, or the command, in the pack's settings (/elf-setup-repo).`];
  });
}

/** The servers of required_mcp, each with a request that only reads: `<server>: <request>`, one per line. */
export const requiredMcp = (setting: string) =>
  setting.split('\n').map(line => /^\s*(\S+):\s+(.+?)\s*$/.exec(line)).filter(m => m !== null).map(m => ({ server: m[1] ?? '', request: m[2] ?? '' }));

/** What is wrong with the MCP servers the project cannot do without: each gets its request, through a small model. */
export async function mcpProblems(setting: string, servers: string[], without = ''): Promise<string[]> {
  const asked = requiredMcp(setting).map(async ({ server, request }) => {
    const name = servers.find(s => s === server || s.endsWith(`:${server}`));
    if (!name) return `The MCP server ${server}, which required_mcp names, is not connected on this machine: \`claude mcp list\` shows its state; sign in with \`claude\` (/mcp).${without && ` ${without}`}`;
    const tools = `mcp__${name.replace(/[^A-Za-z0-9_-]/g, '_')}`;
    const prompt = `Use the tools of the MCP server ${name} for this request, which only reads: ${request}\nChange nothing. Answer with the one word WORKS when the server answered it with data, and otherwise with FAILED and what it said.`;
    const said = await probe('claude', ['-p', prompt, '--model', 'haiku', '--strict-mcp-config', '--mcp-config', MCP_FILE, '--allowedTools', tools, 'ToolSearch'], 180_000);
    return said.ok && /\bWORKS\b/.test(said.stdout) && !/\bFAILED\b/.test(said.stdout) ? '' : `The MCP server ${name} did not answer the request of required_mcp (“${request}”): ${tail(said.out) || 'nothing came back'}.`;
  });
  return (await Promise.all(asked)).filter(Boolean);
}

/**
 * The commands of start_checks. A line may begin with `/regex/`, which said before 0.18.0 what tasks
 * it is for; a slash inside it is written `\\/`, which tells it from a command that is a path.
 */
export const startChecks = (setting: string) =>
  setting.split('\n').map(line => line.trim().replace(/^\/(?:\\.|[^/\\])+\/i?\s+/, '')).filter(Boolean);

if (import.meta.main) {
  const problems = [...retiredKeyProblems(), ...(await machineProblems()), ...qaProblems(), ...gateProblems(input('publish_gates'), `${input('final_checks')}\n${input('advisory_checks')}`)];
  const required = requiredMcp(input('required_mcp'));
  const without = await writeStepMcp('', required.map(each => each.server));
  if (without) console.error(`Warning, not an error: ${without}`);
  problems.push(...(await mcpProblems(input('required_mcp'), stepServers(), without)));
  // The slow part runs only on a machine whose tools and logins are ready.
  if (!problems.length) {
    const path = await qaTesterPathProblem();
    if (path) problems.push(path);
    problems.push(...(await failingChecks([...new Set([input('commit_checks').trim(), input('final_checks').trim(), ...startChecks(input('start_checks'))].filter(Boolean))])));
  }
  // The PATH a run's shell steps see, which is the one that found or missed each tool above.
  if (problems.length) problems.push(`PATH of a run: ${(await probe('bash', ['-c', 'printf %s "$PATH"'])).stdout}`);
  if (problems.length) refuse(`This machine is not ready for Engineering.\n\n${problems.map(p => `- ${p}`).join('\n')}`);
  else emit({ ready: true });
}
