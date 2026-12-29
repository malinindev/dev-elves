// The examples of evals/ are what they say: this checks them without a model.
import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const EVALS = resolve(import.meta.dir, '..', 'evals');
const examples = readdirSync(EVALS).filter(name => /^\d\d-/.test(name));
const answerOf = (example: string) => JSON.parse(readFileSync(join(EVALS, example, 'answer.json'), 'utf8')) as { not_met: string[]; also: string[]; bug: string | null };

test('eight examples have a bug and four have none', () => {
  expect(examples).toHaveLength(12);
  expect(examples.filter(example => answerOf(example).bug)).toHaveLength(8);
});

test.each(examples)('%s: the answer names its requirements, and the tests of its code pass', example => {
  const ids = [...readFileSync(join(EVALS, example, 'requirements.md'), 'utf8').matchAll(/^- \*\*((?:R|AE)\d+)\.\*\*/gm)].map(match => match[1] as string);
  const { not_met, also, bug } = answerOf(example);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toEqual(expect.arrayContaining([...not_met, ...also]));
  expect(not_met.length > 0).toBe(bug !== null);
  const done = spawnSync('bun', ['test'], { cwd: join(EVALS, example, 'code'), encoding: 'utf8' });
  expect({ status: done.status, said: done.status ? done.stderr.slice(-1000) : '' }).toEqual({ status: 0, said: '' });
});
