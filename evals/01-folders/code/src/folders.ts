import { Access } from './access.ts';
import { type Node, Refused, type Role, Store } from './store.ts';

const MAX_DEPTH = 5;
const MAX_NAME = 80;
// Upper case first: "Straße" and "STRASSE" are one name.
const sameName = (a: string, b: string) => a.toUpperCase().toLowerCase() === b.toUpperCase().toLowerCase();

export class Folders {
  readonly store = new Store();
  private access: Access;
  private deletions = 0;

  constructor(private owner: string) {
    this.access = new Access(this.store, owner);
  }

  create(person: string, kind: Node['kind'], name: string, parent: string | null): Node {
    if (parent) this.folder(parent);
    this.mustEdit(person, parent);
    const clean = this.freeName(name, parent, kind);
    if (kind === 'folder' && this.depth(parent) + 1 > MAX_DEPTH) throw new Refused(`Folders nest up to ${MAX_DEPTH} levels deep.`);
    return this.store.add({ kind, name: clean, parent });
  }

  rename(person: string, id: string, name: string) {
    const node = this.store.live(id);
    this.mustEdit(person, id);
    node.name = this.freeName(name, node.parent, node.kind, id);
  }

  move(person: string, id: string, to: string | null) {
    const node = this.store.live(id);
    if (to) this.folder(to);
    this.mustEdit(person, id);
    if (node.parent === null) this.mustEdit(person, null);
    this.mustEdit(person, to);
    if (to && this.store.path(to).some(each => each.id === id)) throw new Refused('A folder cannot be moved into itself.');
    if (node.kind === 'folder' && this.depth(to) + this.height(id) > MAX_DEPTH) throw new Refused(`Folders nest up to ${MAX_DEPTH} levels deep.`);
    this.freeName(node.name, to, node.kind, id);
    node.parent = to;
    this.access.moved(id);
  }

  share(person: string, id: string, withPerson: string, role: Role) {
    const node = this.folder(id);
    this.mustEdit(person, id);
    node.shares[withPerson] = role;
    this.access.shared(id);
  }

  remove(person: string, id: string) {
    this.store.live(id);
    this.mustEdit(person, id);
    const mark = `deletion-${++this.deletions}`;
    for (const node of this.store.inside(id)) node.trash ??= mark;
  }

  restore(person: string, id: string) {
    const node = this.store.get(id);
    if (!node.trash) throw new Refused(`"${node.name}" is not in the trash.`);
    this.mustEdit(person, id);
    const mark = node.trash;
    const parent = node.parent && !this.store.get(node.parent).trash ? node.parent : null;
    node.name = this.nameForRestored(node, parent);
    for (const each of this.store.inside(id)) if (each.trash === mark) each.trash = null;
    if (parent !== node.parent) {
      node.parent = parent;
      this.access.moved(id);
    }
  }

  list(person: string, id: string | null): Node[] {
    if (id) {
      this.folder(id);
      this.mustSee(person, id);
    }
    return this.store
      .children(id)
      .filter(node => !node.trash && this.access.roleOf(person, node.id))
      .sort((a, b) => Number(a.kind === 'document') - Number(b.kind === 'document') || a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }));
  }

  open(person: string, id: string): Node {
    const node = this.store.live(id);
    this.mustSee(person, id);
    return node;
  }

  search(person: string, text: string): Node[] {
    const wanted = text.trim().toLowerCase();
    if (!wanted) return [];
    return this.store.all().filter(node => !node.trash && node.name.toLowerCase().includes(wanted) && this.access.roleOf(person, node.id));
  }

  private folder(id: string): Node {
    const node = this.store.live(id);
    if (node.kind !== 'folder') throw new Refused(`"${node.name}" is not a folder.`);
    return node;
  }
  private mustEdit(person: string, id: string | null) {
    if (this.access.roleOf(person, id) === 'edit') return;
    throw new Refused(id ? `You cannot change "${this.store.get(id).name}".` : 'Only the owner changes what is at the top level.');
  }
  private mustSee(person: string, id: string) {
    if (!this.access.roleOf(person, id)) throw new Refused('This folder is not shared with you.');
  }
  private depth(id: string | null): number {
    return id ? this.store.path(id).length : 0;
  }
  /** Levels of folders from this one down, itself included. */
  private height(id: string): number {
    const below = this.store.children(id).filter(node => node.kind === 'folder');
    return 1 + Math.max(0, ...below.map(node => this.height(node.id)));
  }
  private freeName(name: string, parent: string | null, kind: Node['kind'], self?: string): string {
    const clean = name.trim();
    if (!clean || [...clean].length > MAX_NAME) throw new Refused(`A name has 1 to ${MAX_NAME} characters.`);
    if (kind === 'folder' && this.taken(clean, parent, self)) throw new Refused(`There is a folder "${clean}" here already.`);
    return clean;
  }
  private taken(name: string, parent: string | null, self?: string): boolean {
    return this.store.children(parent).some(node => node.kind === 'folder' && !node.trash && node.id !== self && sameName(node.name, name));
  }
  /** Its name may have been taken while it was in the trash. */
  private nameForRestored(node: Node, parent: string | null): string {
    if (node.kind !== 'folder' || !this.taken(node.name, parent, node.id)) return node.name;
    for (let n = 2; ; n += 1) {
      const suffix = ` (${n})`;
      const name = [...node.name].slice(0, MAX_NAME - suffix.length).join('') + suffix;
      if (!this.taken(name, parent, node.id)) return name;
    }
  }
}
