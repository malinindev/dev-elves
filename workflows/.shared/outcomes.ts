// Reads what nodes of this run recorded, from the engine's node-outcome listing.
import { readFileSync } from 'node:fs';

export type NodeEntry = {
  node_id: string;
  state: string;
  output?: Record<string, unknown>;
  error?: string;
  loop_group_path?: { groupId: string; iteration: number }[];
};

function nodes(): NodeEntry[] {
  return (JSON.parse(readFileSync(process.env.NODE_OUTCOMES_FILE ?? '', 'utf8')) as { nodes: NodeEntry[] }).nodes;
}

/** Orders two runs of a node by their loops' iterations, the outer loop first. */
function byIteration(a: NodeEntry, b: NodeEntry): number {
  const [left, right] = [a.loop_group_path ?? [], b.loop_group_path ?? []];
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const difference = (left[i]?.iteration ?? 0) - (right[i]?.iteration ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/**
 * The output of the latest completed run of a node: one whose id ends with `suffix` (inside a
 * loop or an included block), or with `exact`, the top-level node of exactly that id.
 */
export function lastOutput(suffix: string, exact = false): Record<string, unknown> | null {
  const matches = nodes()
    .filter(n => n.state === 'completed' && n.output && (n.node_id === suffix || (!exact && (n.node_id.endsWith(`.${suffix}`) || n.node_id.endsWith(`__${suffix}`)))))
    .sort(byIteration);
  return matches.at(-1)?.output ?? null;
}

/**
 * The include prefix of the running node (`plan__` for `plan__review.round`, '' at the top
 * level), from the engine's own record of it; null when the engine gives none.
 */
function ownPrefix(): string | null {
  const execution = process.env.ARCHON_NODE_EXECUTION;
  if (!execution) return null;
  return (JSON.parse(execution) as { path: string }).path.match(/^(.*__)/)?.[1] ?? '';
}

/**
 * The recorded runs of the node at this step path of the running node's own workflow: `draft`, or
 * `review.round` for a loop body node, under the prefix an including workflow gave it
 * (`plan__draft`). A body node of the same id in another loop is not it. Without the engine's
 * record of the running node, any include prefix matches.
 */
function runsAt(path: string): NodeEntry[] {
  const prefix = ownPrefix();
  const at = (n: NodeEntry) => (prefix === null ? n.node_id === path || n.node_id.endsWith(`__${path}`) : n.node_id === `${prefix}${path}`);
  return nodes().filter(at).sort(byIteration);
}

/**
 * The latest run of the node at this step path (see runsAt): its output when it completed, null
 * when it failed, was skipped or never ran. A binding to a failed producer fails the reading node,
 * so a node that must go on past a failed producer reads it here instead.
 */
export function latestOutput(path: string): Record<string, unknown> | null {
  const run = runsAt(path).at(-1);
  return run?.state === 'completed' && run.output ? run.output : null;
}

/** The latest run of the loop group at this step path (see runsAt), with the body steps that failed in it. */
export function groupRun(path: string): { state: string; failed: NodeEntry[] } | null {
  const run = runsAt(path).at(-1);
  if (!run) return null;
  return { state: run.state, failed: nodes().filter(n => n.state === 'failed' && n.node_id.startsWith(`${run.node_id}.`)) };
}
