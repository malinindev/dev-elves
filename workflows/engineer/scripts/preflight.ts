// What a run needs from the machine, checked before it starts and within its first minute: a run
// that would fail an hour in on a missing login or a broken check command does not start, and says
// exactly what to fix. Every tool is called the way the run calls it: the check commands and
// `claude` through `bash -c`, not a login shell, which could put another `claude` first on PATH.
import { spawn, spawnSync } from 'node:child_process';
import { emit, input, refuse } from 'archon:script';

// The check commands run side by side for this long. One still running then is stopped with all it
// started and passes: it resolved its tools, which is what the trial is for. Diff-based checks on
// the start commit see no change and end sooner.
const TRIAL_MS = 40_000;
const PLUGINS = ['compound-engineering@engineering-workflows', 'revmux@engineering-workflows'];
const GIT_MIN = [2, 40];

type Ran = { ok: boolean; stdout: string; out: string };
const run = (command: string, args: string[], timeout = 15_000): Ran => {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`.trim();
  return { ok: !result.error && result.status === 0, stdout: result.stdout ?? '', out };
};
const tail = (text: string) => text.split('\n').slice(-15).join('\n');
const json = <T>(text: string, fallback: T): T => {
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
};

/** A check command run for TRIAL_MS at most: '' when it passed or was still running, else its output. */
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
      resolve(code === 0 ? '' : tail(out) || `exit ${code}`);
    });
  });
}

/** What is wrong with the machine for this run, one line each; empty when it may start. */
export function machineProblems(): string[] {
  const problems: string[] = [];
  const version = /(\d+)\.(\d+)/.exec(run('git', ['--version']).stdout)?.slice(1).map(Number) ?? [0, 0];
  if (version[0] < GIT_MIN[0] || (version[0] === GIT_MIN[0] && version[1] < GIT_MIN[1])) problems.push(`git ${GIT_MIN.join('.')} or newer is needed, found ${version.join('.')}.`);
  if (!run('git', ['rev-parse', 'HEAD']).ok) problems.push('git cannot read the checkout: `git rev-parse HEAD` fails.');
  if (!run('git', ['config', 'user.email']).stdout.trim()) problems.push('git has no commit identity: set `git config --global user.name` and `user.email`.');
  const gh = run('gh', ['auth', 'status']);
  if (!gh.ok) problems.push(`GitHub CLI is not logged in: \`gh auth status\` says: ${tail(gh.out)}. Run \`gh auth login\`.`);
  const claude = run('bash', ['-c', 'claude auth status --json']);
  if (!(claude.ok && json<{ loggedIn?: boolean }>(claude.stdout, {}).loggedIn === true)) {
    problems.push(`Claude Code is not logged in for the shell the run's checks use: \`bash -c 'claude auth status --json'\` says: ${tail(claude.out) || 'nothing'}. Log in with \`claude\` (/login), or put the logged-in \`claude\` first on PATH.`);
  }
  const codex = run('codex', ['login', 'status']);
  if (!codex.ok) problems.push(`Codex is not logged in: \`codex login status\` says: ${tail(codex.out) || 'nothing'}. Run \`codex login\`.`);
  const revmux = run('revmux', ['--version']);
  if (!revmux.ok) problems.push(`revmux is missing or broken: \`revmux --version\` says: ${tail(revmux.out) || 'nothing'}. Run toolchain/setup.sh.`);
  const enabled = json<{ id: string; enabled?: boolean }[]>(run('bash', ['-c', 'claude plugin list --json']).stdout, []).filter(p => p.enabled !== false).map(p => p.id);
  const missing = PLUGINS.filter(p => !enabled.includes(p));
  if (missing.length) problems.push(`Claude Code plugins missing: ${missing.join(', ')}. Run toolchain/setup.sh.`);
  return problems;
}

/** The check commands that fail, each with its output. */
export async function failingChecks(commands: string[]): Promise<string[]> {
  const results = await Promise.all(commands.map(trial));
  return commands.flatMap((command, index) => (results[index] ? [`The check command fails on the commit the run starts from: \`${command}\`:\n${results[index]}\nFix it, or the command, in the pack's settings (/setup-repo).`] : []));
}

if (import.meta.main) {
  const commands = [...new Set([input('verify_command').trim(), input('integration_command').trim()].filter(Boolean))];
  const problems = machineProblems();
  // A machine that is not ready refuses at once; the commands are tried only on a ready one.
  if (!problems.length) {
    const failing = await failingChecks(commands);
    // A continued run's checkout holds the earlier run's work, which may be why it stopped: a check
    // that fails there is the run's to fix, so it is named and the run goes on.
    if (process.env.ADOPTED_RUN_DIR) failing.forEach(f => console.error(`Warning: ${f.replace('on the commit the run starts from', 'on the work the run goes on from')}`));
    else problems.push(...failing);
  }
  // The PATH the run's shell steps see, which is the one that found or missed each tool above.
  if (problems.length) problems.push(`PATH of the run: ${run('bash', ['-c', 'printf %s "$PATH"']).stdout}`);
  if (problems.length) refuse(`The run did not start: this machine is not ready for it.\n\n${problems.map(p => `- ${p}`).join('\n')}`);
  else emit({ ready: true });
}
