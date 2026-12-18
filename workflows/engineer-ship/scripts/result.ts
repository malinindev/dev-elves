// The delivery round's result, checked against GitHub rather than against what the agents said:
// as many pull requests as the plan has slices; every one open, carrying the task key (when the
// task has one) in its branch and title, with green CI on its head; a stack
// is chained (the bottom on the base branch, each next one on the layer below, every layer adding
// commits and contained in the layer above); the top head is the validated commit; the checkout
// is clean. Code that moved means it must be validated again.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Pr = { url: string; base: string; head: string };
type Check = { __typename?: string; name?: string; context?: string; status?: string; conclusion?: string; state?: string };
type Remote = { state: string; title: string; headRefOid: string; headRefName: string; baseRefName: string; statusCheckRollup: Check[] };
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const baseBranch = process.env.BASE_BRANCH ?? '';
const read = <T>(file: string, fallback: T): T => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as T) : fallback);
const prs = read<Pr[]>(join(artifacts, 'ship', 'prs.json'), []);
const slices = read<unknown[]>(join(artifacts, 'plan', 'slices.json'), []);
const checked = input('checked');
const taskKey = input('task_key').toLowerCase();
const published = JSON.parse(input('published')) as { status: string; pr_urls: string[]; single_fallback: boolean; note: string };
const babysat = JSON.parse(input('babysat') || 'null') as { status: string; residuals: string } | null;
const evidence = JSON.parse(input('evidence') || 'null') as { error: string } | null;
const notes = [published.note, babysat?.residuals ?? '', evidence?.error ?? ''];

const git = (...args: string[]) => spawnSync('git', args, { encoding: 'utf8' });
const remote = prs.map(pr => {
  const view = spawnSync('gh', ['pr', 'view', pr.url, '--json', 'state,title,headRefOid,headRefName,baseRefName,statusCheckRollup'], { encoding: 'utf8' });
  return view.status === 0 ? (JSON.parse(view.stdout) as Remote) : null;
});
const layers = remote.every(r => r !== null) ? (remote as Remote[]) : [];
if (layers.length) git('fetch', '--quiet', 'origin', baseBranch, ...layers.map(l => l.headRefName));

/** Checks out the top branch and fast-forwards it to GitHub's copy, which babysitting may have updated. */
function syncTop(branch: string): string {
  if (git('checkout', '--quiet', branch).status !== 0) return `cannot check out ${branch}`;
  if (git('merge', '--ff-only', '--quiet', `origin/${branch}`).status !== 0) return `the local ${branch} has diverged from GitHub's`;
  return '';
}

const hasCi = existsSync('.github/workflows');
const green = (c: Check) => (c.__typename === 'StatusContext' ? c.state === 'SUCCESS' : c.status === 'COMPLETED' && ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? ''));

function deliveryProblem(moved: () => boolean): string {
  const planned = Math.max(slices.length, 1);
  const fellBack = planned > 1 && prs.length === 1 && published.single_fallback && input('stack') !== 'always';
  if (prs.length !== planned && !fellBack) return `the plan has ${planned} pull requests, ${prs.length} were published`;
  if (!layers.length || layers.some(l => l.state !== 'OPEN')) return `a pull request is not open or cannot be read: ${prs.map(p => p.url).join(', ')}`;
  for (const layer of taskKey ? layers : []) {
    if (!layer.headRefName.toLowerCase().includes(taskKey)) return `branch ${layer.headRefName} does not carry the task key ${taskKey}`;
    if (!layer.title.toLowerCase().includes(taskKey)) return `the pull request "${layer.title}" does not carry the task key ${taskKey} in its title`;
  }
  if (layers[0].baseRefName !== baseBranch) return `the bottom pull request targets ${layers[0].baseRefName}, not ${baseBranch}`;
  for (let i = 1; i < layers.length; i += 1) {
    if (layers[i].baseRefName !== layers[i - 1].headRefName) return `layer ${i + 1} targets ${layers[i].baseRefName}, not the layer below (${layers[i - 1].headRefName})`;
  }
  const sync = syncTop(layers.at(-1)?.headRefName ?? '');
  if (sync) return sync;
  for (let i = 0; i < layers.length; i += 1) {
    const below = i === 0 ? `origin/${baseBranch}` : layers[i - 1].headRefOid;
    if (git('rev-list', '--count', `${below}..${layers[i].headRefOid}`).stdout.trim() === '0') return `${layers[i].headRefName} adds no commits over the layer below`;
    const above = i + 1 < layers.length ? layers[i + 1].headRefOid : 'HEAD';
    if (git('merge-base', '--is-ancestor', layers[i].headRefOid, above).status !== 0) return `${layers[i].headRefName} is not contained in the layer above it`;
  }
  // Code that moved is validated again, and its CI is checked on that round's delivery.
  if (moved()) return '';
  for (const layer of layers) {
    const red = layer.statusCheckRollup.filter(c => !green(c)).map(c => c.name ?? c.context ?? 'a check');
    if (red.length) return `CI is not green on ${layer.headRefName}: ${red.join(', ')}`;
    if (hasCi && layer.statusCheckRollup.length === 0) return `no CI result on ${layer.headRefName}, though the repository has workflows`;
  }
  return '';
}

const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = () => execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';
const movedNow = () => dirty() || head() !== checked || layers.at(-1)?.headRefOid !== head();

let status = 'ready';
const problem = published.status === 'published' ? deliveryProblem(movedNow) : '';
if (published.status !== 'published') status = 'failed';
else if (problem) [status, notes[0]] = ['failed', `Delivery check: ${problem}.`];
else if (babysat?.status === 'needs-human') status = 'needs-human';
else if (babysat?.status !== 'ready') status = 'failed';

const top = layers.at(-1);
const moved = movedNow();
if (moved) notes.push(`Validated ${checked.slice(0, 12)}; the branch is now at ${head().slice(0, 12)}${dirty() ? ' with uncommitted changes' : ''}; the top pull request's head is ${top?.headRefOid?.slice(0, 12) ?? 'unknown'}.`);

emit({ status, pr_urls: prs.map(p => p.url), moved, note: notes.filter(Boolean).join('\n') });
