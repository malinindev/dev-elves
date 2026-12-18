// Reads what nodes of this run recorded, from the engine's node-outcome listing.
import { readFileSync } from 'node:fs';

export type NodeEntry = {
  node_id: string;
  state: string;
  output?: Record<string, unknown>;
  loop_group_path?: { groupId: string; iteration: number }[];
};

function nodes(): NodeEntry[] {
  return (JSON.parse(readFileSync(process.env.NODE_OUTCOMES_FILE ?? '', 'utf8')) as { nodes: NodeEntry[] }).nodes;
}

export const iteration = (n: NodeEntry) => n.loop_group_path?.at(-1)?.iteration ?? 0;

const named = (n: NodeEntry, suffix: string) =>
  n.node_id === suffix || n.node_id.endsWith(`.${suffix}`) || n.node_id.endsWith(`__${suffix}`);

/** Every recorded run of a node whose id ends with `suffix`, in any state, by loop iteration. */
export function runsOf(suffix: string): NodeEntry[] {
  return nodes().filter(n => named(n, suffix)).sort((a, b) => iteration(a) - iteration(b));
}

/**
 * The output of the latest completed run of a node: one whose id ends with `suffix` (inside a
 * loop or an included block), or with `exact`, the top-level node of exactly that id.
 */
export function lastOutput(suffix: string, exact = false): Record<string, unknown> | null {
  const matches = nodes()
    .filter(n => n.state === 'completed' && n.output && (n.node_id === suffix || (!exact && (n.node_id.endsWith(`.${suffix}`) || n.node_id.endsWith(`__${suffix}`)))))
    .sort((a, b) => iteration(a) - iteration(b));
  return matches.at(-1)?.output ?? null;
}

/** Whether any node whose id ends with `suffix` completed. */
export function ran(suffix: string): boolean {
  return nodes().some(n => n.state === 'completed' && (n.node_id === suffix || n.node_id.endsWith(`.${suffix}`) || n.node_id.endsWith(`__${suffix}`)));
}
