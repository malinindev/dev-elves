export type Role = 'owner' | 'admin' | 'guest';
/** A person in the list. An invited one has no `joined` and an `expires`; accepting turns the invitation into a member. */
export type Entry = { email: string; role: Role; joined: number | null; expires: number | null };
export type LogLine = { at: number; by: string; what: string };

export class Refused extends Error {}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const normal = (email: string) => email.trim().toLowerCase();

export class Workspace {
  readonly log: LogLine[] = [];
  private entries = new Map<string, Entry>();

  constructor(creator: string, private now: () => number) {
    const email = normal(creator);
    this.entries.set(email, { email, role: 'owner', joined: now(), expires: null });
    this.write(email, 'created the workspace');
  }

  invite(by: string, address: string, role: Role) {
    const actor = this.member(by);
    const email = normal(address);
    if (actor.role === 'guest') throw new Refused('Guests cannot invite.');
    if (role === 'owner' && actor.role !== 'owner') throw new Refused('Only an owner can invite an owner.');
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new Refused(`"${address}" is not an e-mail address.`);
    if (this.entries.get(email)?.joined) throw new Refused(`${email} is a member already.`);
    this.entries.set(email, { email, role, joined: null, expires: this.now() + WEEK_MS });
    this.write(actor.email, `invited ${email} as ${role}`);
  }

  /** `address` is the one the person has signed in with. */
  accept(address: string) {
    const entry = this.entries.get(normal(address));
    if (!entry || entry.joined || !this.isOpen(entry)) throw new Refused('There is no open invitation for this address.');
    Object.assign(entry, { joined: this.now(), expires: null });
    this.write(entry.email, `joined as ${entry.role}`);
  }

  withdraw(by: string, address: string) {
    const actor = this.member(by);
    const entry = this.entries.get(normal(address));
    if (!entry || entry.joined || !this.isOpen(entry)) throw new Refused('There is no open invitation for this address.');
    this.mayManage(actor, entry);
    this.entries.delete(entry.email);
    this.write(actor.email, `withdrew the invitation of ${entry.email}`);
  }

  setRole(by: string, address: string, role: Role) {
    const [actor, target] = [this.member(by), this.member(address)];
    this.mayManage(actor, target);
    if (role === 'owner' && actor.role !== 'owner') throw new Refused('Only an owner can make somebody an owner.');
    if (role === target.role) return;
    this.keepsAnOwner(target);
    this.write(actor.email, `changed ${target.email} from ${target.role} to ${role}`);
    target.role = role;
  }

  remove(by: string, address: string) {
    const [actor, target] = [this.member(by), this.member(address)];
    if (actor === target) return this.leave(by);
    this.mayManage(actor, target);
    this.keepsAnOwner(target);
    this.entries.delete(target.email);
    this.write(actor.email, `removed ${target.email}`);
  }

  leave(by: string) {
    const member = this.member(by);
    this.keepsAnOwner(member);
    this.entries.delete(member.email);
    this.write(member.email, 'left');
  }

  list(): Entry[] {
    return [...this.entries.values()]
      .filter(entry => this.isOpen(entry))
      .sort((a, b) => Number(!a.joined) - Number(!b.joined) || (a.email < b.email ? -1 : 1))
      .map(entry => ({ ...entry }));
  }

  /** A member, or an invitation that has not run out. */
  private isOpen({ expires }: Entry): boolean {
    return expires === null || this.now() < expires;
  }
  private member(address: string): Entry {
    const entry = this.entries.get(normal(address));
    if (!entry?.joined) throw new Refused(`${normal(address)} is not a member.`);
    return entry;
  }
  private mayManage(actor: Entry, target: Entry) {
    if (actor.role === 'guest') throw new Refused('Guests cannot change members.');
    if (target.role === 'owner' && actor.role !== 'owner') throw new Refused('Only an owner can change an owner.');
  }
  /** Refuses to take the last owner away. */
  private keepsAnOwner(target: Entry) {
    if (target.role !== 'owner') return;
    const others = this.list().filter(({ email, role }) => role === 'owner' && email !== target.email);
    if (!others.length) throw new Refused('A workspace needs an owner: make somebody else an owner first.');
  }
  private write(by: string, what: string) {
    this.log.push({ at: this.now(), by, what });
  }
}
