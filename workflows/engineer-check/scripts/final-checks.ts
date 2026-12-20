// The project's final checks on the whole change (final_checks; commit_checks when it is empty),
// with a clean checkout and no committed planning documents, before anything is published. A
// failure goes to a fix while check_rounds allows one; past that it is an open remark, and the
// change is published anyway: the pull requests say what is red.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { VALIDATED_FILE } from '../../.shared/refusals.ts';
import { addRemarks, WHOLE } from '../../.shared/remarks.ts';
import { checkCommands, runChecks } from '../../.shared/run-checks.ts';

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
const dir = join(process.env.ARTIFACTS_DIR ?? '', 'check');
mkdirSync(dir, { recursive: true });
const counter = join(dir, 'final-attempts');
const attempt = (existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0) + 1;
writeFileSync(counter, String(attempt));
// The final loop runs at most six checks, so five fixes, each checked after it.
const fixes = Math.min(Number(input('check_rounds')) || 2, 5);

const dirty = git('status', '--porcelain').split('\n').filter(Boolean);
// `-z` keeps non-ASCII paths unquoted.
const planning = git('diff', '--name-only', '-z', input('base'), 'HEAD').split('\0').filter(path => /^docs\/(plans|brainstorms|ideation)\//.test(path));
const problems = [
  dirty.length ? `Uncommitted changes in the checkout: ${dirty.join(', ')}. Commit them where they belong or remove them.` : '',
  planning.length ? `Planning documents are committed and must not be: ${planning.join(', ')}. Remove them from the branch.` : '',
].filter(Boolean);
const checked = runChecks(checkCommands('', input('final_checks').trim() || input('commit_checks')), 'final');
const passed = checked.passed && problems.length === 0;
const done = passed || attempt > fixes;
const findings = join(dir, `final-${attempt}.md`);
const log = checked.passed ? '' : `The project's final checks failed. Their log, ${checked.log}, ends with:\n\n${readFileSync(checked.log, 'utf8').slice(-6000)}`;
writeFileSync(findings, [...problems, log].filter(Boolean).join('\n\n') || 'None.');
// While a fix runs, what the checks left is open: a fix that fails stops the loop before the next
// round could say it (loop-ended reads this).
const open = join(dir, 'final-open.md');
if (done) rmSync(open, { force: true });
else writeFileSync(open, `They were red when the fix of them started: see ${checked.passed ? findings : checked.log}\n`);
if (done && !passed) addRemarks(WHOLE, [`The final checks still fail after ${fixes} fixes, so the change is published with them red: ${[...problems, checked.passed ? '' : `see ${checked.log}`].filter(Boolean).join(' ')}`]);
const sha = git('rev-parse', 'HEAD');
if (done) writeFileSync(VALIDATED_FILE(), sha);
emit({ passed, done, findings, sha });
