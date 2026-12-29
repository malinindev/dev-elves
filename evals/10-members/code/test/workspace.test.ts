import { describe, expect, test } from 'bun:test';
import { type Role, Workspace } from '../src/workspace.ts';

const DAY = 24 * 60 * 60 * 1000;
function workspace(people: Record<string, Role> = {}) {
  const clock = { now: 1_000_000 };
  const it = new Workspace('ann@example.com', () => clock.now);
  for (const [name, role] of Object.entries(people)) {
    it.invite('ann@example.com', `${name}@example.com`, role);
    it.accept(`${name}@example.com`);
  }
  return { it, clock, roles: () => it.list().map(({ email, role, joined }) => `${email.split('@')[0]} ${role}${joined ? '' : ' (invited)'}`) };
}
const at = (name: string) => `${name}@example.com`;

describe('invitations', () => {
  test('are for 7 days, and once', () => {
    const { it, clock, roles } = workspace();
    it.invite(at('ann'), 'Bob@Example.com', 'admin');
    clock.now += 6 * DAY;
    it.invite(at('ann'), at('bob'), 'guest');
    clock.now += 7 * DAY - 1;
    expect(roles()).toEqual(['ann owner', 'bob guest (invited)']);
    it.accept('BOB@example.com');
    expect(roles()).toEqual(['ann owner', 'bob guest']);
    expect(() => it.accept(at('bob'))).toThrow('no open invitation');
    expect(() => it.invite(at('ann'), at('bob'), 'admin')).toThrow('member already');
    it.invite(at('ann'), at('eve'), 'guest');
    clock.now += 7 * DAY;
    expect(() => it.accept(at('eve'))).toThrow('no open invitation');
    expect(roles()).toEqual(['ann owner', 'bob guest']);
  });
  test('come from owners and admins', () => {
    const { it } = workspace({ bob: 'admin', eve: 'guest' });
    expect(() => it.invite(at('eve'), at('x'), 'guest')).toThrow('Guests cannot');
    expect(() => it.invite(at('bob'), at('x'), 'owner')).toThrow('Only an owner');
    it.invite(at('bob'), at('x'), 'admin');
  });
});

describe('roles', () => {
  test('an admin changes admins and guests, not owners', () => {
    const { it, roles } = workspace({ bob: 'admin', eve: 'guest' });
    it.setRole(at('bob'), at('eve'), 'admin');
    expect(() => it.setRole(at('bob'), at('eve'), 'owner')).toThrow('Only an owner');
    expect(() => it.setRole(at('bob'), at('ann'), 'guest')).toThrow('Only an owner');
    expect(() => it.remove(at('bob'), at('ann'))).toThrow('Only an owner');
    it.remove(at('eve'), at('bob'));
    expect(roles()).toEqual(['ann owner', 'eve admin']);
  });
});

describe('the last owner', () => {
  test('cannot leave, be removed or get another role', () => {
    const { it } = workspace({ bob: 'admin' });
    expect(() => it.leave(at('ann'))).toThrow('needs an owner');
    expect(() => it.remove(at('ann'), at('ann'))).toThrow('needs an owner');
    expect(() => it.setRole(at('ann'), at('ann'), 'admin')).toThrow('needs an owner');
  });
  test('can go once there is another', () => {
    const { it, roles } = workspace({ bob: 'admin' });
    it.setRole(at('ann'), at('bob'), 'owner');
    it.leave(at('ann'));
    expect(roles()).toEqual(['bob owner']);
    expect(() => it.leave(at('bob'))).toThrow('needs an owner');
  });
});

test('the log has what was done, and nothing that was refused', () => {
  const { it } = workspace({ bob: 'admin', eve: 'guest' });
  const before = it.log.length;
  expect(() => it.setRole(at('bob'), at('eve'), 'owner')).toThrow();
  expect(() => it.leave(at('ann'))).toThrow();
  expect(it.log).toHaveLength(before);
  it.setRole(at('bob'), at('eve'), 'admin');
  expect(it.log.at(-1)).toEqual({ at: 1_000_000, by: at('bob'), what: 'changed eve@example.com from guest to admin' });
});
