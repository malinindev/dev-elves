// The checks of finished pull requests, each on its own branch and without a model: the project's
// commit and final checks (what passed on the same code is not run again), and whether
// the app still starts on it. Leaves the checkout on the top branch.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import type { CheckResult } from '../../.shared/flow.ts';
import { git, refsOf } from '../../.shared/git-stack.ts';
import { branchesOf, read } from '../../.shared/journal.ts';
import { startApps, stopApp } from '../../.shared/qa-app.ts';
import { checkCommands, runChecks } from '../../.shared/run-checks.ts';

const journal = read();
const commands = checkCommands(input('commit_checks'), input('final_checks'));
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

const results: CheckResult[] = [];
for (const at of JSON.parse(input('prs')) as number[]) {
  const pr = journal.prs[at];
  if (!pr) continue;
  git('checkout', '--quiet', pr.branch);
  const ran = runChecks(commands, `pr-${at + 1}`);
  const log = ran.passed && hasApp && !pr.app_started ? await appProblem(`pr-${at + 1}`) : '';
  results.push({ pr: at, passed: ran.passed && !log, app_started: ran.passed && hasApp && !log, log: log || ran.log });
  // Checks may write files (a cache, a report): the next branch starts clean.
  git('reset', '--quiet', '--hard');
  git('clean', '--quiet', '-fd');
  if (!results.at(-1)?.passed && !pr.checks_open) break;
}
const top = Object.keys(refsOf(branchesOf(journal))).at(-1);
if (top) git('checkout', '--quiet', top);
emit({ results });
