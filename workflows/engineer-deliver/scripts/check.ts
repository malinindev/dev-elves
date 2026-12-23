// The checks of finished pull requests, each on its own branch and without a model: the project's
// commit and final checks (what passed on the same code is not run again), whether the app still
// starts on it, and, once in a pull request's life, advisory_checks: a command whose word fails
// nothing, such as a check that asks a model. Leaves the checkout on the top branch.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import type { CheckResult } from '../../.shared/flow.ts';
import { commitOf, git, refsOf } from '../../.shared/git-stack.ts';
import { branchesOf, read } from '../../.shared/journal.ts';
import { startApps, stopApp } from '../../.shared/qa-app.ts';
import { checkCommands, runChecks } from '../../.shared/run-checks.ts';

const journal = read();
const commands = checkCommands(input('commit_checks'), input('final_checks'));
const advisory = checkCommands('', input('advisory_checks'));
const ADVICE_TIMEOUT_MS = 20 * 60_000;
const settings = { apps: input('qa_apps'), command: input('qa_start_command'), ready_path: input('qa_ready_path'), seed: input('qa_seed_command'), base: journal.base, login: input('qa_login_test'), users: input('qa_users') };
const hasApp = Boolean(settings.apps.trim() || settings.command.trim()) && journal.scenarios.length > 0;

/** Starts the app on the code checked out and stops it; returns the log of a start that failed. */
async function appProblem(label: string): Promise<string> {
  const started = await startApps(settings, Date.now() + 25 * 60_000, false);
  stopApp();
  if (!('problem' in started)) return '';
  const log = join(process.env.ARTIFACTS_DIR ?? '', 'checks', `${label}-app-${Date.now()}.log`);
  mkdirSync(join(log, '..'), { recursive: true });
  writeFileSync(log, `The app does not start on this code, and it did before the run (${started.problem}):\n${started.error}\n`);
  return log;
}

/** Checks may write files (a cache, a report): what comes next starts clean. */
function clean() {
  git('reset', '--quiet', '--hard');
  git('clean', '--quiet', '-fd');
}

const results: CheckResult[] = [];
for (const at of JSON.parse(input('prs')) as number[]) {
  const pr = journal.prs[at];
  if (!pr) continue;
  git('checkout', '--quiet', pr.branch);
  const ran = runChecks(commands, `pr-${at + 1}`);
  const log = ran.passed && hasApp && !pr.app_started ? await appProblem(`pr-${at + 1}`) : '';
  const passed = ran.passed && !log;
  results.push({ pr: at, passed, app_started: ran.passed && hasApp && !log, log: log || ran.log, advised: false, advice: '' });
  clean();
  if (!passed && !pr.checks_open) break;
}
// Advice waits until nothing is left to fix: a check that then fails after its fix fails because of it.
if (results.every(r => r.passed || journal.prs[r.pr]?.checks_open)) {
  for (const result of results.filter(r => r.passed && !journal.prs[r.pr]?.advised)) {
    git('checkout', '--quiet', journal.prs[result.pr]?.branch ?? '');
    // The pull requests below have a run of their own. A commit, for a tag may have the branch's name.
    const env = { PR_BASE: commitOf(`refs/heads/${journal.prs[result.pr - 1]?.branch}`) || journal.base };
    const { ran, passed, log } = runChecks(advisory, `pr-${result.pr + 1}-advice`, { timeout: ADVICE_TIMEOUT_MS, env });
    Object.assign(result, { advised: ran, advice: passed ? '' : log });
    clean();
    if (!passed) break;
  }
}
const top = Object.keys(refsOf(branchesOf(journal))).at(-1);
if (top) git('checkout', '--quiet', top);
emit({ results });
