// Attaches blind QA videos and screenshots to the bottom pull request, once.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const marker = join(artifacts, 'ship', 'evidence-attached');
const prs = JSON.parse(readFileSync(join(artifacts, 'ship', 'prs.json'), 'utf8')) as { url: string }[];
const qa = join(artifacts, 'qa');
const files = existsSync(qa) ? readdirSync(qa).filter(f => /\.(webm|mp4|png)$/.test(f)).sort() : [];

if (existsSync(marker) || files.length === 0 || prs.length === 0) {
  emit({ attached: 0 });
} else {
  const args = ['pr', 'edit', prs[0].url, ...files.flatMap(f => ['--attach', join(qa, f)])];
  const result = spawnSync('gh', args, { encoding: 'utf8' });
  if (result.status === 0) writeFileSync(marker, files.join('\n'));
  else console.error(`engineering-workflows: could not attach QA evidence: ${result.stderr}`);
  emit({ attached: result.status === 0 ? files.length : 0 });
}
