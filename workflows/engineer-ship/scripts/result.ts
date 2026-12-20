// The delivery's result, checked against GitHub rather than against what the agents said: as
// many pull requests as the plan has slices; every one open and not a draft, carrying the task
// key (when the task has one) in its branch and title, with green CI on its head, also when the
// code moved; a stack is chained (the bottom on the base branch, each next one on the layer below,
// every layer adding commits and contained in the layer above); the checkout is clean. Code that
// moved after validation, beyond the learnings commit, is reported. Once pull requests are
// published, what this check finds wrong is an open remark (`remarks`), not a failure.
// A push a gate of the repository refused, at any step, is `refused`, with the gate's output for
// the fix.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';
import { recordRefusal } from '../../.shared/refusals.ts';
import { returnToRunBranch } from '../../.shared/run-branch.ts';

type Pr = { url: string; base: string; head: string };
type Check = { __typename?: string; name?: string; context?: string; status?: string; conclusion?: string; state?: string };
type Remote = { state: string; isDraft: boolean; title: string; headRefOid: string; headRefName: string; baseRefName: string; statusCheckRollup: Check[] };
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const baseBranch = process.env.BASE_BRANCH ?? '';
const read = <T>(file: string, fallback: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback);
const prs = read<Pr[]>(join(artifacts, 'ship', 'prs.json'), []);
const slices = read<unknown[]>(join(artifacts, 'plan', 'slices.json'), []);
const checked = input('checked');
const taskKey = input('task_key').toLowerCase();
const published = JSON.parse(input('published')) as { status: string; pr_urls: string[]; single_fallback: boolean; note: string };
const babysat = JSON.parse(input('babysat') || 'null') as { status: string; residuals: string; bot_rounds?: number; critical?: boolean } | null;
const evidence = JSON.parse(input('evidence') || 'null') as { error: string } | null;
const learnings = JSON.parse(input('learnings') || 'null') as { files: string[] } | null;
const notes = [published.note];
const residuals = [babysat?.residuals ?? '', evidence?.error ? `The blind QA videos could not be attached: ${evidence.error}` : ''];
const reported = babysat?.status === 'remarks';

const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8' });
/** GitHub's view of a pull request, asked once more after a failure; null when it gave none. */
function view(url: string): Remote | null {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const answer = spawnSync('gh', ['pr', 'view', url, '--json', 'state,isDraft,title,headRefOid,headRefName,baseRefName,statusCheckRollup'], { encoding: 'utf8' });
    if (answer.status === 0) return JSON.parse(answer.stdout) as Remote;
    if (attempt === 0) Bun.sleepSync(10_000);
  }
  return null;
}
// The bot rounds count across the run's deliveries: a later babysitter reads them.
if (babysat) {
  const file = join(artifacts, 'ship', 'bot-rounds.json');
  const before = read<{ rounds: number }>(file, { rounds: 0 });
  mkdirSync(join(artifacts, 'ship'), { recursive: true });
  writeFileSync(file, JSON.stringify({ rounds: before.rounds + (babysat.bot_rounds ?? 0), critical: babysat.critical ?? false }));
}

// A pull request is never left a draft: one the publisher opened as a draft is made ready here.
const remote = prs.map(pr => {
  const answer = view(pr.url);
  if (published.status !== 'published' || !answer?.isDraft || answer.state !== 'OPEN') return answer;
  return spawnSync('gh', ['pr', 'ready', pr.url]).status === 0 ? view(pr.url) : answer;
});
const layers = remote.every(r => r !== null) ? (remote as Remote[]) : [];
if (layers.length) git('fetch', '--quiet', 'origin', baseBranch, ...layers.map(l => l.headRefName));

/**
 * Fast-forwards the local branches to GitHub's copies, which babysitting may have updated, and
 * leaves the top one checked out: the next round places fixes by the local branches.
 */
function syncLayers(branches: string[]): string {
  const top = branches.at(-1) ?? '';
  if (git('checkout', '--quiet', top).status !== 0) return `cannot check out ${top}`;
  if (git('merge', '--ff-only', '--quiet', `origin/${top}`).status !== 0) return `the local ${top} has diverged from GitHub's`;
  const diverged = branches.slice(0, -1).find(branch => git('fetch', '--quiet', 'origin', `${branch}:${branch}`).status !== 0);
  return diverged ? `the local ${diverged} has diverged from GitHub's` : '';
}

const closed = layers.find(l => l.state !== 'OPEN');
const hasCi = existsSync('.github/workflows');
const green = (c: Check) => (c.__typename === 'StatusContext' ? c.state === 'SUCCESS' : c.status === 'COMPLETED' && ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? ''));

function deliveryProblem(): string {
  const planned = Math.max(slices.length, 1);
  const fellBack = planned > 1 && prs.length === 1 && published.single_fallback && input('stack') !== 'always';
  if (prs.length !== planned && !fellBack) return `the plan has ${planned} pull requests, ${prs.length} were published`;
  if (!layers.length) return `a pull request cannot be read: ${prs.map(p => p.url).join(', ')}`;
  if (closed) return `${closed.headRefName} is ${closed.state.toLowerCase()}, not open`;
  const draft = layers.find(l => l.isDraft);
  if (draft) return `${draft.headRefName} is a draft`;
  for (const layer of taskKey ? layers : []) {
    if (!layer.headRefName.toLowerCase().includes(taskKey)) return `branch ${layer.headRefName} does not carry the task key ${taskKey}`;
    if (!layer.title.toLowerCase().includes(taskKey)) return `the pull request "${layer.title}" does not carry the task key ${taskKey} in its title`;
  }
  if (layers[0].baseRefName !== baseBranch) return `the bottom pull request targets ${layers[0].baseRefName}, not ${baseBranch}`;
  for (let i = 1; i < layers.length; i += 1) {
    if (layers[i].baseRefName !== layers[i - 1].headRefName) return `layer ${i + 1} targets ${layers[i].baseRefName}, not the layer below (${layers[i - 1].headRefName})`;
  }
  const sync = syncLayers(layers.map(l => l.headRefName));
  if (sync) return sync;
  for (let i = 0; i < layers.length; i += 1) {
    const below = i === 0 ? `origin/${baseBranch}` : layers[i - 1].headRefOid;
    if (git('rev-list', '--count', `${below}..${layers[i].headRefOid}`).stdout.trim() === '0') return `${layers[i].headRefName} adds no commits over the layer below`;
    const above = i + 1 < layers.length ? layers[i + 1].headRefOid : 'HEAD';
    if (git('merge-base', '--is-ancestor', layers[i].headRefOid, above).status !== 0) return `${layers[i].headRefName} is not contained in the layer above it`;
  }
  // Red CI is what babysitting reports when a test is not this change's or a lower layer broke it.
  if (reported) return '';
  if (dirty() || layers.at(-1)?.headRefOid !== head()) return 'the checkout is not at the top pull request\'s head, or has uncommitted changes';
  for (const layer of layers) {
    const red = layer.statusCheckRollup.filter(c => !green(c)).map(c => c.name ?? c.context ?? 'a check');
    if (red.length) return `CI is not green on ${layer.headRefName}: ${red.join(', ')}`;
    if (hasCi && layer.statusCheckRollup.length === 0) return `no CI result on ${layer.headRefName}, though the repository has workflows`;
  }
  return '';
}

const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = () => execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';
// The learnings commit is the only change after validation that is not validated again.
const changedFiles = () => execFileSync('git', ['diff', '--name-only', checked, 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const movedNow = () => dirty() || changedFiles().some(file => !(learnings?.files ?? []).includes(file));

/** The gate's output the publisher saved, kept under a name of its own; the publisher's note without one. */
function refusal(): string {
  // The checkout goes back to the top of the stack, which holds all the commits: babysitting may
  // have left it on a lower pull request's branch. The fix starts from there.
  const top = prs.at(-1)?.head;
  // A rebuild of the stack that stopped on a conflict is undone first, or no branch can be checked out.
  const rebasing = ['rebase-merge', 'rebase-apply'].some(dir => existsSync(git('rev-parse', '--git-path', dir).stdout.trim()));
  if (rebasing && spawnSync('gh', ['stack', 'rebase', '--abort'], { stdio: 'ignore' }).status !== 0) git('rebase', '--abort');
  if (top && git('checkout', '--quiet', top).status !== 0) throw new Error(`A gate refused the push, and the checkout cannot go back to the top branch ${top}: ${git('status', '--short').stdout}`);
  return recordRefusal(`A gate of the repository refused the push: ${published.note}`, input('base'));
}

let status = 'ready';
// The publisher, the learnings step or the babysitter saves what a gate refused at the push.
const refused = published.status === 'refused' || existsSync(join(artifacts, 'ship', 'refusal.md'));
const problem = refused ? refusal() : published.status === 'published' ? deliveryProblem() : '';
// Publishing and babysitting leave the checkout on a pull request's branch; the run goes on from its own.
notes.push(returnToRunBranch());
// A pull request GitHub shows closed or merged delivers nothing: the run failed to deliver.
if (refused) status = 'refused';
else if (published.status !== 'published' || !prs.length || closed) status = 'failed';
else if (problem || reported) status = 'remarks';
else if (babysat?.status !== 'ready') {
  status = 'remarks';
  residuals.push(`Watching CI and the bots' reviews did not finish (${babysat?.status ?? 'no report'}).`);
}

const top = layers.at(-1);
const moved = movedNow();
if (moved) notes.push(`Validated ${checked.slice(0, 12)}; the branch is now at ${head().slice(0, 12)}${dirty() ? ' with uncommitted changes' : ''}; the top pull request's head is ${top?.headRefOid?.slice(0, 12) ?? 'unknown'}.`);

emit({ status, pr_urls: prs.length ? prs.map(p => p.url) : published.pr_urls, moved, problem: refused ? problem : problem ? `Delivery check: ${problem}.` : '', note: notes.filter(Boolean).join('\n'), residuals: residuals.filter(Boolean).join('\n') });
