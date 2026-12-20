// Attaches what the last replay of blind QA's recorded tests left (the video of each scenario that
// proves an acceptance criterion, on each device, and the screenshot of each test that failed) to
// the bottom pull request, when that replay tested the code being published: a replay of earlier
// code is no evidence of this one. Each file is attached once per content: a later QA round's new
// recording is attached too. Only regular files are read, and a failed upload is reported, not ignored.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { emit } from 'archon:script';

const artifacts = process.env.ARTIFACTS_DIR ?? '';
const registry = join(artifacts, 'ship', 'attached.json');
const attached = existsSync(registry) ? (JSON.parse(readFileSync(registry, 'utf8')) as string[]) : [];
const prsFile = join(artifacts, 'ship', 'prs.json');
// No list: the delivery check fails the publication, and nothing is attached here.
const prs = existsSync(prsFile) ? (JSON.parse(readFileSync(prsFile, 'utf8')) as { url: string; head?: string }[]) : [];
const qa = join(artifacts, 'qa');

const tested = existsSync(join(qa, 'tested-tree')) ? readFileSync(join(qa, 'tested-tree'), 'utf8').trim() : '';
// The top branch holds the whole published stack.
const current = spawnSync('git', ['rev-parse', `${prs.at(-1)?.head ?? 'HEAD'}^{tree}`], { encoding: 'utf8' }).stdout.trim();
const scenarios = existsSync(join(qa, 'scenarios.md')) ? [...readFileSync(join(qa, 'scenarios.md'), 'utf8').matchAll(/^## ([^:\n]+):/gm)].map(m => m[1].trim()) : [];
const wanted = new Set(scenarios.flatMap(id => [`${id}.webm`, `${id}.png`, `${id}-mobile.webm`, `${id}-mobile.png`]));
const files = (existsSync(qa) ? readdirSync(qa) : [])
  .filter(f => wanted.has(f))
  .map(f => join(qa, f))
  .filter(f => lstatSync(f).isFile())
  .map(f => ({ file: f, digest: createHash('sha256').update(readFileSync(f)).digest('hex') }))
  .filter(f => !attached.includes(f.digest));

if (files.length && tested !== current) {
  emit({ attached: 0, error: 'The blind QA recordings are of earlier code than the code published, so none were attached.' });
} else if (files.length === 0 || prs.length === 0) {
  emit({ attached: 0, error: '' });
} else {
  // gh attaches at most 50 files per command.
  const done: string[] = [];
  const errors: string[] = [];
  for (let i = 0; i < files.length; i += 40) {
    const batch = files.slice(i, i + 40);
    const result = spawnSync('gh', ['pr', 'edit', prs[0].url, ...batch.flatMap(f => ['--attach', f.file])], { encoding: 'utf8' });
    if (result.status === 0) done.push(...batch.map(f => f.digest));
    else errors.push(result.stderr.trim());
  }
  writeFileSync(registry, JSON.stringify([...attached, ...done]));
  emit({ attached: done.length, error: errors.length ? `QA evidence was not fully attached: ${errors.join('; ')}` : '' });
}
