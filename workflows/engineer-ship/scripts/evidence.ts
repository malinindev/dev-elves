// Attaches blind QA videos and screenshots to the bottom pull request. Each file is attached
// once per content: a later QA round's new recording is attached too. Only regular files are
// read, and a failed upload is reported, not ignored.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const registry = join(artifacts, 'ship', 'attached.json');
const attached = existsSync(registry) ? (JSON.parse(readFileSync(registry, 'utf8')) as string[]) : [];
const prs = JSON.parse(readFileSync(join(artifacts, 'ship', 'prs.json'), 'utf8')) as { url: string }[];
const qa = join(artifacts, 'qa');

const files = (existsSync(qa) ? readdirSync(qa) : [])
  .filter(f => /\.(webm|mp4|png)$/.test(f))
  .map(f => join(qa, f))
  .filter(f => lstatSync(f).isFile())
  .map(f => ({ file: f, digest: createHash('sha256').update(readFileSync(f)).digest('hex') }))
  .filter(f => !attached.includes(f.digest));

if (files.length === 0 || prs.length === 0) {
  emit({ attached: 0, error: '' });
} else {
  const result = spawnSync('gh', ['pr', 'edit', prs[0].url, ...files.flatMap(f => ['--attach', f.file])], { encoding: 'utf8' });
  if (result.status === 0) writeFileSync(registry, JSON.stringify([...attached, ...files.map(f => f.digest)]));
  emit({ attached: result.status === 0 ? files.length : 0, error: result.status === 0 ? '' : `QA evidence was not attached: ${result.stderr.trim()}` });
}
