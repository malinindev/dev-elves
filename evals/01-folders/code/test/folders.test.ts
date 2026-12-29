import { describe, expect, test } from 'bun:test';
import { Folders } from '../src/folders.ts';

const OWNER = 'olga';
function workspace() {
  const folders = new Folders(OWNER);
  const plans = folders.create(OWNER, 'folder', 'Plans', null);
  const year = folders.create(OWNER, 'folder', '2026', plans.id);
  const budget = folders.create(OWNER, 'document', 'Budget', year.id);
  const team = folders.create(OWNER, 'folder', 'Team', null);
  return { folders, plans, year, budget, team };
}

describe('names', () => {
  test('are 1 to 80 characters and not taken', () => {
    const { folders } = workspace();
    expect(() => folders.create(OWNER, 'folder', '   ', null)).toThrow('1 to 80');
    expect(() => folders.create(OWNER, 'folder', 'x'.repeat(81), null)).toThrow('1 to 80');
    expect(() => folders.create(OWNER, 'folder', 'plans', null)).toThrow('already');
  });
});

describe('nesting', () => {
  test('goes 5 levels deep, also after a move', () => {
    const { folders, year, team } = workspace();
    let last = year.id;
    for (const name of ['a', 'b', 'c']) last = folders.create(OWNER, 'folder', name, last).id;
    expect(() => folders.create(OWNER, 'folder', 'd', last)).toThrow('5 levels');
    expect(() => folders.move(OWNER, team.id, last)).toThrow('5 levels');
  });
  test('has no circles', () => {
    const { folders, plans, year } = workspace();
    expect(() => folders.move(OWNER, plans.id, year.id)).toThrow('into itself');
    expect(() => folders.move(OWNER, plans.id, plans.id)).toThrow('into itself');
  });
});

describe('access', () => {
  test('reaches everything inside, and the strongest role counts', () => {
    const { folders, plans, year, budget } = workspace();
    folders.share(OWNER, plans.id, 'ann', 'view');
    expect(folders.open('ann', budget.id).name).toBe('Budget');
    expect(() => folders.rename('ann', budget.id, 'x')).toThrow('cannot change');
    folders.share(OWNER, year.id, 'ann', 'edit');
    folders.rename('ann', budget.id, 'Budget 2');
    expect(() => folders.rename('ann', plans.id, 'x')).toThrow('cannot change');
  });
  test('of the old place is gone after a move, that of the new one holds', () => {
    const { folders, plans, year, team } = workspace();
    folders.share(OWNER, plans.id, 'ann', 'view');
    folders.share(OWNER, team.id, 'bob', 'edit');
    expect(folders.open('ann', year.id).name).toBe('2026');
    expect(() => folders.open('bob', year.id)).toThrow('not shared');
    folders.move(OWNER, year.id, team.id);
    expect(() => folders.open('ann', year.id)).toThrow('not shared');
    expect(folders.open('bob', year.id).name).toBe('2026');
  });
  test('a move needs edit on both', () => {
    const { folders, year, team } = workspace();
    folders.share(OWNER, year.id, 'ann', 'edit');
    expect(() => folders.move('ann', year.id, team.id)).toThrow('cannot change "Team"');
    expect(() => folders.move('ann', year.id, null)).toThrow('top level');
  });
});

describe('the trash', () => {
  test('gives back what was deleted together', () => {
    const { folders, plans, year, budget } = workspace();
    const old = folders.create(OWNER, 'folder', 'Old', plans.id);
    folders.remove(OWNER, old.id);
    folders.remove(OWNER, plans.id);
    expect(folders.search(OWNER, 'budget')).toEqual([]);
    folders.restore(OWNER, plans.id);
    expect(folders.open(OWNER, budget.id).parent).toBe(year.id);
    expect(() => folders.open(OWNER, old.id)).toThrow('in the trash');
  });
  test('restores to the top level when the parent is deleted', () => {
    const { folders, plans, year } = workspace();
    folders.remove(OWNER, year.id);
    folders.remove(OWNER, plans.id);
    folders.restore(OWNER, year.id);
    expect(folders.list(OWNER, null).map(node => node.name)).toEqual(['2026', 'Team']);
  });
});

test('a list has folders first, then documents, by name', () => {
  const { folders, plans } = workspace();
  folders.create(OWNER, 'document', 'alpha', plans.id);
  folders.create(OWNER, 'folder', 'zeta', plans.id);
  folders.create(OWNER, 'folder', 'Beta', plans.id);
  expect(folders.list(OWNER, plans.id).map(node => node.name)).toEqual(['2026', 'Beta', 'zeta', 'alpha']);
});
