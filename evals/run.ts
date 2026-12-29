#!/usr/bin/env bun
// How well Codex's requirements check finds bugs:
//
//   bun evals/run.ts [--prompt <file>] [--times 3] [--only 01,05] [--jobs 6]
//
// Each example is a small change with its requirements. Eight have a bug that breaks one of them, four
// have none. The check gets an example as it gets the work of a run: the same prompt, effort and form
// of the answer (engineer-deliver), a repository with the change committed, and the document beside it. It does not get
// `answer.json`. `--prompt` tries another text of the prompt without changing the pack.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

const HERE = import.meta.dir;
const DELIVER = resolve(HERE, '..', 'workflows', 'engineer-deliver');
const { values } = parseArgs({
  options: {
    prompt: { type: 'string', default: join(DELIVER, 'commands', 'requirements.md') },
    times: { type: 'string', default: '3' },
    only: { type: 'string', default: '' },
    jobs: { type: 'string', default: '6' },
  },
});

type Verdict = { id: string; status: 'met' | 'not-met' | 'unclear'; evidence: string };
/** A bug shows in `not_met`, where one of them is enough, and may show in `also`. */
type Answer = { not_met: string[]; also: string[]; bug: string | null };
type Node = { id: string; effort?: string; output_format?: object; nodes?: Node[]; loop_group?: { nodes: Node[] } };

const nodesOf = (nodes: Node[]): Node[] => nodes.flatMap(node => [node, ...nodesOf(node.loop_group?.nodes ?? [])]);
const deliver = Bun.YAML.parse(readFileSync(join(DELIVER, 'engineer-deliver.yaml'), 'utf8')) as { nodes: Node[] };
const step = nodesOf(deliver.nodes).find(node => node.id === 'requirements');
if (!step?.output_format || !step.effort) throw new Error('engineer-deliver.yaml has no step `requirements` with an effort and an output_format');

const prompt = readFileSync(values.prompt, 'utf8');
const only = values.only.split(',').filter(Boolean);
const examples = readdirSync(HERE, { withFileTypes: true })
  .filter(each => each.isDirectory() && /^\d\d-/.test(each.name) && (!only.length || only.some(name => each.name.startsWith(name))))
  .map(each => each.name)
  .sort();
const root = mkdtempSync(join(tmpdir(), 'requirements-check-'));
process.on('exit', () => rmSync(root, { recursive: true, force: true }));

async function sh(command: string[], cwd: string, stdin = ''): Promise<string> {
  const done = Bun.spawn(command, { cwd, stdin: new Blob([stdin]), stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = await Promise.all([new Response(done.stdout).text(), new Response(done.stderr).text()]);
  if ((await done.exited) !== 0) throw new Error(`\`${command.slice(0, 2).join(' ')}\` failed: ${(err || out).trim().slice(-1000)}`);
  return out;
}

async function check(example: string, time: number) {
  // Nothing in the path or in the folder says which example it is.
  const folder = join(root, crypto.randomUUID().slice(0, 8));
  const [repository, artifacts] = [join(folder, 'project'), join(folder, 'artifacts')];
  mkdirSync(repository, { recursive: true });
  mkdirSync(join(artifacts, 'plan'), { recursive: true });
  const git = (...args: string[]) => sh(['git', '-c', 'user.name=dev', '-c', 'user.email=dev@example.com', ...args], repository);
  await git('init', '-q', '-b', 'main');
  writeFileSync(join(repository, 'package.json'), '{ "private": true, "type": "module", "scripts": { "test": "bun test" } }\n');
  await git('add', '-A');
  await git('commit', '-qm', 'Start');
  const base = (await git('rev-parse', 'HEAD')).trim();
  cpSync(join(HERE, example, 'code'), repository, { recursive: true });
  await git('add', '-A');
  await git('commit', '-qm', 'The change');
  for (const file of ['doc.md', 'plan/approved-doc.md']) cpSync(join(HERE, example, 'requirements.md'), join(artifacts, file));

  const schema = join(folder, 'schema.json');
  const said = join(folder, 'said.json');
  writeFileSync(schema, JSON.stringify(step?.output_format));
  const text = prompt.replaceAll('$ARTIFACTS_DIR', artifacts).replaceAll('$pick.output.base', base).replaceAll('$pick.output.requirements', '');
  const started = Date.now();
  // A run gives Codex the whole machine; here it may write in the copy alone, which is enough to run the tests.
  const events = await sh(['codex', 'exec', '--ephemeral', '--json', '--sandbox', 'workspace-write', '--effort', step?.effort ?? '', '--output-schema', schema, '--output-last-message', said, '-'], repository, text);
  const seconds = Math.round((Date.now() - started) / 1000);
  const used = events.split('\n').filter(line => line.includes('"turn.completed"')).map(line => (JSON.parse(line) as { usage: { input_tokens: number; output_tokens: number } }).usage);
  const { items } = JSON.parse(readFileSync(said, 'utf8')) as { items: Verdict[] };
  const { not_met, also } = JSON.parse(readFileSync(join(HERE, example, 'answer.json'), 'utf8')) as Answer;
  const failed = items.filter(item => item.status === 'not-met');
  return {
    example,
    time,
    bug: not_met.length ? failed.some(item => not_met.includes(item.id)) : null,
    false_alarms: failed.filter(item => ![...not_met, ...also].includes(item.id)),
    unclear: items.filter(item => item.status === 'unclear'),
    items,
    seconds,
    tokens: used.reduce((all, usage) => all + usage.input_tokens + usage.output_tokens, 0),
  };
}
type Check = Awaited<ReturnType<typeof check>>;

const waiting = Array.from({ length: Number(values.times) }, (_, n) => n + 1).flatMap(time => examples.map(example => ({ example, time })));
const checks: Check[] = [];
const broken: string[] = [];
await Promise.all(
  Array.from({ length: Number(values.jobs) }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const { example, time } = next;
      const done = await check(example, time).catch((error: Error) => void broken.push(`${example}, time ${time}: ${error.message}`));
      if (done) checks.push(done);
      console.error(`${example} ${time}: ${done ? `${done.bug === false ? 'BUG MISSED, ' : ''}false alarms ${done.false_alarms.length}` : 'no answer'}`);
    }
  }),
);

const log = join(HERE, 'results', `${new Date().toISOString().slice(0, 19).replaceAll(':', '-')}.json`);
mkdirSync(join(HERE, 'results'), { recursive: true });
writeFileSync(log, `${JSON.stringify({ prompt, checks, broken }, null, 2)}\n`);

const row = (cells: (string | number)[]) => console.log(`| ${cells.join(' | ')} |`);
row(['Example', 'Bug found', 'False alarms', 'Unclear']);
row(['---', '---', '---', '---']);
for (const example of examples) {
  const own = checks.filter(each => each.example === example);
  const ids = (of: (each: Check) => Verdict[]) => own.flatMap(of).map(item => item.id).join(', ') || '-';
  row([example, own.some(each => each.bug === null) ? 'no bug in it' : `${own.filter(each => each.bug).length} of ${own.length}`, ids(each => each.false_alarms), ids(each => each.unclear)]);
}
const withBug = checks.filter(each => each.bug !== null);
const sum = (numbers: number[]) => numbers.reduce((all, each) => all + each, 0);
console.log(`
Bugs found: ${withBug.filter(each => each.bug).length} of ${withBug.length}
False alarms: ${sum(checks.map(each => each.false_alarms.length))} in ${sum(checks.map(each => each.items.length))} verdicts
Codex: ${checks.length} answers, ${(sum(checks.map(each => each.tokens)) / 1e6).toFixed(1)} million tokens, ${Math.round(sum(checks.map(each => each.seconds)) / Math.max(checks.length, 1))} s each
Everything it said: ${log}`);
if (broken.length) {
  console.log(`\nNo answer:\n${broken.join('\n')}`);
  process.exit(1);
}
