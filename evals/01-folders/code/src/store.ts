export type Role = 'view' | 'edit';
export type Node = {
  id: string;
  kind: 'folder' | 'document';
  name: string;
  parent: string | null;
  /** Roles given on this folder itself. */
  shares: Record<string, Role>;
  /** Set while in the trash; what was deleted together has the same mark. */
  trash: string | null;
};

export class Refused extends Error {}

export class Store {
  private nodes = new Map<string, Node>();
  private next = 1;

  add(node: Omit<Node, 'id' | 'shares' | 'trash'>): Node {
    const made: Node = { ...node, id: `n${this.next++}`, shares: {}, trash: null };
    this.nodes.set(made.id, made);
    return made;
  }
  get(id: string): Node {
    const node = this.nodes.get(id);
    if (!node) throw new Refused('There is no such folder or document.');
    return node;
  }
  live(id: string): Node {
    const node = this.get(id);
    if (node.trash) throw new Refused(`"${node.name}" is in the trash.`);
    return node;
  }
  children(parent: string | null): Node[] {
    return [...this.nodes.values()].filter(node => node.parent === parent);
  }
  all(): Node[] {
    return [...this.nodes.values()];
  }
  /** The node and everything inside it. */
  inside(id: string): Node[] {
    return [this.get(id), ...this.children(id).flatMap(child => this.inside(child.id))];
  }
  /** From the node up to the top level. */
  path(id: string): Node[] {
    const node = this.get(id);
    return node.parent ? [node, ...this.path(node.parent)] : [node];
  }
}
