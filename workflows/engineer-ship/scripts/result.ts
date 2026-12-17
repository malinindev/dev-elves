// The delivery round's result: where the pull requests stand, and whether the code moved after
// it was validated (CI fixes, review fixes, captured learnings), which sends it back to validation.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit, input } from 'archon:script';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const prsFile = join(artifacts, 'ship', 'prs.json');
const prs = existsSync(prsFile) ? (JSON.parse(readFileSync(prsFile, 'utf8')) as { url: string }[]) : [];
const checked = readFileSync(join(artifacts, 'check', 'checked-sha'), 'utf8').trim();
const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const published = JSON.parse(input('published')) as { status: string; note: string };
const babysat = JSON.parse(input('babysat') || 'null') as { status: string; residuals: string } | null;

let status = 'ready';
if (published.status !== 'published' || prs.length === 0) status = 'failed';
else if (babysat?.status === 'needs-human') status = 'needs-human';
else if (babysat?.status !== 'ready') status = 'failed';

emit({
  status,
  pr_urls: prs.map(p => p.url),
  moved: head !== checked,
  note: [published.note, babysat?.residuals ?? ''].filter(Boolean).join('\n'),
});
