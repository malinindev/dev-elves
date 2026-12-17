// The delivery round's result, checked against GitHub rather than against what the agents said:
// every pull request is open; a stack is chained (the bottom on the base branch, each next one on
// the layer below, every layer's head inside the top one); the top head is the validated commit;
// the checkout is clean. Anything else means the code moved and must be validated again.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

type Pr = { url: string; base: string; head: string };
type Remote = { state: string; headRefOid: string; headRefName: string; baseRefName: string };
const artifacts = process.env.ARTIFACTS_DIR ?? '';
const prsFile = join(artifacts, 'ship', 'prs.json');
const prs = existsSync(prsFile) ? (JSON.parse(readFileSync(prsFile, 'utf8')) as Pr[]) : [];
const checked = input('checked');
const published = JSON.parse(input('published')) as { status: string; pr_urls: string[]; note: string };
const babysat = JSON.parse(input('babysat') || 'null') as { status: string; residuals: string } | null;
const evidence = JSON.parse(input('evidence') || 'null') as { error: string } | null;
const notes = [published.note, babysat?.residuals ?? '', evidence?.error ?? ''];

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim();
/** Checks out the branch and fast-forwards it to GitHub's copy, which babysitting may have updated. */
function syncBranch(branch: string) {
  spawnSync('git', ['checkout', '--quiet', branch]);
  if (spawnSync('git', ['fetch', '--quiet', 'origin', branch]).status === 0) spawnSync('git', ['merge', '--ff-only', '--quiet', 'FETCH_HEAD']);
}
const remote = prs.map(pr => {
  const view = spawnSync('gh', ['pr', 'view', pr.url, '--json', 'state,headRefOid,headRefName,baseRefName'], { encoding: 'utf8' });
  return view.status === 0 ? (JSON.parse(view.stdout) as Remote) : null;
});
const top = remote.at(-1);
if (top?.headRefName) syncBranch(top.headRefName);
const head = git('rev-parse', 'HEAD');
const dirty = git('status', '--porcelain') !== '';

function chainProblem(): string {
  if (remote.some(r => r === null || r.state !== 'OPEN')) return `a pull request is not open or cannot be read: ${prs.map(p => p.url).join(', ')}`;
  const layers = remote as Remote[];
  if (layers[0].baseRefName !== (process.env.BASE_BRANCH ?? '')) return `the bottom pull request targets ${layers[0].baseRefName}, not ${(process.env.BASE_BRANCH ?? '')}`;
  for (let i = 1; i < layers.length; i += 1) {
    if (layers[i].baseRefName !== layers[i - 1].headRefName) return `layer ${i + 1} targets ${layers[i].baseRefName}, not the layer below (${layers[i - 1].headRefName})`;
  }
  for (let i = 0; i < layers.length; i += 1) {
    const above = i + 1 < layers.length ? layers[i + 1].headRefOid : head;
    if (spawnSync('git', ['merge-base', '--is-ancestor', layers[i].headRefOid, above]).status !== 0) {
      return `layer ${layers[i].headRefName} is not contained in the layer above it`;
    }
  }
  return '';
}

let status = 'ready';
const problem = prs.length ? chainProblem() : '';
if (published.status !== 'published' || prs.length === 0) status = 'failed';
else if (problem) [status, notes[0]] = ['failed', `Delivery check: ${problem}.`];
else if (babysat?.status === 'needs-human') status = 'needs-human';
else if (babysat?.status !== 'ready') status = 'failed';

const moved = dirty || head !== checked || top?.headRefOid !== head;
if (moved) notes.push(`Validated ${checked.slice(0, 12)}; the branch is now at ${head.slice(0, 12)}${dirty ? ' with uncommitted changes' : ''}; the top pull request's head is ${top?.headRefOid?.slice(0, 12) ?? 'unknown'}.`);

emit({ status, pr_urls: prs.map(p => p.url), moved, note: notes.filter(Boolean).join('\n') });
