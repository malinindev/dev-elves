import { expect, test } from 'bun:test';
import { Editor } from '../src/editor.ts';

function editor(text = '') {
  let time = 0;
  const it = new Editor(() => time);
  it.open(text);
  const type = (letters: string) => {
    for (const letter of letters) {
      time += 100;
      it.type(letter);
    }
  };
  return { it, type, wait: (ms: number) => (time += ms) };
}

test('a word is a step, with the space after it', () => {
  const { it, type } = editor();
  type('hello world');
  it.undo();
  expect(it.text).toBe('hello ');
  it.undo();
  expect(it.text).toBe('');
  it.undo();
  expect(it.text).toBe('');
  it.redo();
  it.redo();
  expect(it.text).toBe('hello world');
});

test('a pause starts a new step', () => {
  const { it, type, wait } = editor();
  type('ab');
  wait(2000);
  type('c');
  it.undo();
  expect(it.text).toBe('ab');
});

test('Backspace is a step of its own', () => {
  const { it, type } = editor();
  type('word');
  it.backspace();
  it.backspace();
  expect(it.text).toBe('wo');
  it.undo();
  expect(it.text).toBe('word');
  expect(it.cursor).toBe(4);
  it.undo();
  expect(it.text).toBe('');
});

test('paste, cut and bold are steps of their own', () => {
  const { it } = editor('one two');
  it.paste('!');
  it.paste('!');
  it.bold(0, 3);
  it.cut(0, 3);
  expect(it.text).toBe('ne** two!!');
  it.undo();
  it.undo();
  expect(it.text).toBe('one two!!');
  it.undo();
  expect(it.text).toBe('one two!');
});

test('a new change clears what could be redone', () => {
  const { it, type, wait } = editor();
  type('one two');
  it.undo();
  expect(it.buttons).toEqual({ undo: true, redo: true });
  wait(2000);
  type('x');
  expect(it.buttons).toEqual({ undo: true, redo: false });
  it.redo();
  expect(it.text).toBe('one x');
});

test('moving the cursor ends the step', () => {
  const { it, type } = editor();
  type('ab');
  it.moveCursor(0);
  it.moveCursor(2);
  type('c');
  it.undo();
  expect(it.text).toBe('ab');
});

test('200 steps are kept', () => {
  const { it } = editor();
  for (let n = 0; n < 205; n += 1) it.paste('x');
  for (let n = 0; n < 300; n += 1) it.undo();
  expect(it.text).toBe('xxxxx');
  expect(it.buttons.undo).toBe(false);
});

test('another note has no history', () => {
  const { it, type } = editor();
  type('a');
  it.open('other');
  expect(it.buttons).toEqual({ undo: false, redo: false });
});
