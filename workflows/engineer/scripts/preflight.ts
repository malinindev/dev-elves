// What a run needs from the machine, checked before it starts: a run that would fail an hour in on
// a missing login or a broken check command does not start, and says exactly what to fix. Every
// tool is called the way the run calls it: the check commands and `claude` through `bash -c`, not a
// login shell, which could put another `claude` first on PATH.
import { spawnSync } from 'node:child_process';
import { emit, input, refuse } from 'archon:script';

// A check command still running after this is stopped, with everything it started (coreutils
// `timeout` signals the whole process group), and passes: it resolved its tools, which is what the
// trial is for. Diff-based checks on the start commit see no change and end sooner.
const TRIAL_SECONDS = 180;
const PLUGINS = ['compound-engineering@engineering-workflows', 'revmux@engineering-workflows'];

type Ran = { ok: boolean; out: string; status: number | null };
const run = (command: string, args: string[], timeout = 60_000): Ran => {
  const result = spawnSync(command, args, { encoding: 'utf8', timeout, maxBuffer: 64 * 1024 * 1024 });
  const out = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error ? `\n${result.error.message}` : ''}`.trim();
  return { ok: !result.error && result.status === 0, out, status: result.status };
};
const tail = (text: string) => text.split('\n').slice(-15).join('\n');

/** What is wrong with the machine for this run, one line each; empty when it may start. */
export function preflight(checkCommands: string[]): string[] {
  const problems: string[] = [];
  if (!run('git', ['rev-parse', 'HEAD']).ok) problems.push('git cannot read the checkout: `git rev-parse HEAD` fails.');
  const gh = run('gh', ['auth', 'status']);
  if (!gh.ok) problems.push(`GitHub CLI is not logged in: \`gh auth status\` says: ${tail(gh.out)}. Run \`gh auth login\`.`);
  const claude = run('bash', ['-c', 'claude auth status --json']);
  let loggedIn = false;
  try {
    loggedIn = claude.ok && (JSON.parse(claude.out) as { loggedIn?: boolean }).loggedIn === true;
  } catch {
    loggedIn = false;
  }
  if (!loggedIn) problems.push(`Claude Code is not logged in for the shell the run's checks use: \`bash -c 'claude auth status --json'\` says: ${tail(claude.out) || 'nothing'}. Log in with \`claude\` (/login), or put the logged-in \`claude\` first on PATH.`);
  const codex = run('codex', ['login', 'status']);
  if (!codex.ok) problems.push(`Codex is not logged in: \`codex login status\` says: ${tail(codex.out) || 'nothing'}. Run \`codex login\`.`);
  const revmux = run('revmux', ['--version']);
  if (!revmux.ok) problems.push(`revmux is missing or broken: \`revmux --version\` says: ${tail(revmux.out) || 'nothing'}. Run toolchain/setup.sh.`);
  const listed = run('bash', ['-c', 'claude plugin list --json']);
  let enabled: string[] = [];
  try {
    enabled = (JSON.parse(listed.out) as { id: string; enabled?: boolean }[]).filter(p => p.enabled !== false).map(p => p.id);
  } catch {
    enabled = [];
  }
  const missing = PLUGINS.filter(p => !enabled.includes(p));
  if (missing.length) problems.push(`Claude Code plugins missing: ${missing.join(', ')}. Run toolchain/setup.sh.`);
  for (const command of checkCommands) {
    const trial = run('timeout', ['-k', '10', String(TRIAL_SECONDS), 'bash', '-c', command], (TRIAL_SECONDS + 30) * 1000);
    // 124 and 137: `timeout` stopped it, or killed it after the grace period.
    if (!trial.ok && trial.status !== 124 && trial.status !== 137) problems.push(`The check command fails on the commit the run starts from: \`${command}\`:\n${tail(trial.out)}\nFix it, or the command, in the pack's settings (/setup-repo).`);
  }
  // The PATH the run's shell steps see, which is the one that found or missed each tool above.
  if (problems.length) problems.push(`PATH of the run: ${run('bash', ['-c', 'printf %s "$PATH"']).out}`);
  return problems;
}

if (import.meta.main) {
  // A new run tries the check commands on the commit it starts from; a continued one only the machine.
  const commands = process.env.ADOPTED_RUN_DIR ? [] : [...new Set([input('verify_command').trim(), input('integration_command').trim()].filter(Boolean))];
  const problems = preflight(commands);
  if (problems.length) refuse(`The run did not start: this machine is not ready for it.\n\n${problems.map(p => `- ${p}`).join('\n')}`);
  else emit({ ready: true });
}
