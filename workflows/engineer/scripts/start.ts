// Begins a run: records the commit it started on, writes down what the agents work with (the MCP
// servers the task links to, the rules reviews go by, the test files QA has), and lays out the specification
// as the document the plan is written into. A specification from a run that did not end well is not
// used. An item keyed by a tracker issue (PDF-123) gives the task key that branch names and PR titles
// carry. A run that goes on from an earlier one (`--adopt`, .shared/take-over.ts) gets that run's plan
// and journal, and the commit it started on. A lite run has no planning step: the task is laid out in its place
// (.shared/lite.ts), and the author begins at once. The machine is not checked here: /elf-setup-repo did it.
// The checkout may be the one an earlier stage left, days ago while its document waited for an approval: the
// work begins on the newest commit of the base branch.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';
import { emit, input, item, refuse, runId } from 'archon:script';
import { catchUp, mainCheckout, setUp, uncommitted } from '../../.shared/checkout.ts';
import { earlierRun, isTooOld, beginOnOwnBranch, TOO_OLD } from '../../.shared/earlier-run.ts';
import { clearAway } from '../../.shared/git-stack.ts';
import { layOutTask } from '../../.shared/lite.ts';
import { noteLinked } from '../../.shared/mcp.ts';
import { fixtureFiles } from '../../.shared/qa-env.ts';
import { prepareReviewRules } from '../../.shared/review.ts';
import { takeOver } from '../../.shared/take-over.ts';

type Spec = { outcome?: string; document?: string; approved?: boolean } | null;
const text = input('spec');
const spec = (text && text !== 'null' ? JSON.parse(text) : null) as Spec;
const usable = (spec?.outcome === 'continue' || spec?.outcome === 'ready') && Boolean(spec?.document?.trim());
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const from = earlierRun();

/** The test files the plan's scenarios may name, for its author: a path and a size each. */
function listFixtures() {
  const { files, problems } = fixtureFiles(input('qa_fixtures').trim());
  if (problems.length) console.error(`Warning, not an error: qa_fixtures: ${problems.join(' ')}`);
  mkdirSync(join(artifacts, 'plan'), { recursive: true });
  writeFileSync(join(artifacts, 'plan', 'fixtures.md'), files.map(file => `- ${relative(process.cwd(), file)} (${Math.ceil(statSync(file).size / 1024)} KB)`).join('\n') || 'None.');
}

// There while the checkout is made ready: a run that failed in that, such as in an install, does it again when resumed.
const setupDue = join(artifacts, 'setup-due');
const isSetUpAgain = existsSync(setupDue);
const main = mainCheckout();
// An earlier run that was cut off has its own work here, not committed yet.
const left = from ? [] : uncommitted(main);
// The stage before left the checkout clean, so these are a person's. A run a person starts finds it clean too
// (start-run.ts), but for what `postCreate` wrote, as does one that is resumed after `postCreate` failed.
const isNextStage = item()?.runs.find(run => run.id === runId())?.cause?.kind === 'run_ended';
if (from && isTooOld(from)) refuse(`Run ${basename(from)} ${TOO_OLD}`);
else if (left.length && isNextStage && !isSetUpAgain) refuse(`${process.cwd()} has changes that are not committed, and the run would work over them: ${left.slice(0, 20).join(', ')}. Commit, stash or delete them, then set the run going again with \`archon workflow resume --run ${runId()}\`.`);
else {
  if (left.length) clearAway(`${runId()}/start`, artifacts, 'when the run began');
  beginOnOwnBranch();
  if (!from) {
    writeFileSync(setupDue, '');
    if (catchUp(process.env.BASE_BRANCH ?? '') || isSetUpAgain) setUp(main);
    rmSync(setupDue);
  }
  // Before anything else: until the checkout stands where that run left it, its HEAD is that run's start.
  const base = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const taken = from ? takeOver(from, artifacts, usable ? (spec?.document ?? '') : '', Date.now()) : { planned: false, base: '' };
  if (usable && !taken.planned) {
    writeFileSync(join(artifacts, 'doc.md'), spec?.document ?? '');
    // The plan is written into doc.md; its reviewers check it against the specification as it came.
    writeFileSync(join(artifacts, 'specification.md'), spec?.document ?? '');
  }
  const lite = input('lite') === 'true' && !taken.planned;
  if (lite) layOutTask(artifacts, input('task'), usable ? (spec?.document ?? '') : '', input('branch').trim());
  else listFixtures();
  prepareReviewRules(taken.base || base);
  noteLinked(`${input('task')}\n${text}`);
  const key = item()?.item.key ?? '';
  emit({
    base: taken.base || base,
    planned: taken.planned || lite,
    has_spec: usable,
    spec_approved: usable && spec?.approved === true,
    task_key: /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(key) ? key : '',
  });
}
