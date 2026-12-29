import type { Role, Store } from './store.ts';

const STRENGTH: Record<Role, number> = { view: 1, edit: 2 };
const stronger = (a: Role | null, b: Role | null) => ((a ? STRENGTH[a] : 0) >= (b ? STRENGTH[b] : 0) ? a : b);

/**
 * Who may do what. A list or a search asks for hundreds of nodes, so a role that was worked out is
 * kept until something changes it.
 */
export class Access {
  private known = new Map<string, Role | null>();

  constructor(private store: Store, private owner: string) {}

  roleOf(person: string, id: string | null): Role | null {
    if (person === this.owner) return 'edit';
    if (id === null) return null;
    const key = `${id}:${person}`;
    const kept = this.known.get(key);
    if (kept !== undefined) return kept;
    const node = this.store.get(id);
    const role = stronger(node.shares[person] ?? null, this.roleOf(person, node.parent));
    this.known.set(key, role);
    return role;
  }

  /** A role was given on this folder: it reaches everything inside. */
  shared(id: string) {
    for (const { id: each } of this.store.inside(id)) this.forget(each);
  }

  /** The folder has another parent now. */
  moved(id: string) {
    this.forget(id);
    for (const child of this.store.children(id)) this.forget(child.id);
  }

  private forget(id: string) {
    for (const key of this.known.keys()) if (key.startsWith(`${id}:`)) this.known.delete(key);
  }
}
