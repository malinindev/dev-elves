// Records the commit the run started on and gives the agent steps their MCP servers.
import { execFileSync } from 'node:child_process';
import { emit } from 'archon:script';
import { writeStepMcp } from '../../.shared/mcp.ts';

const skipped = await writeStepMcp();
if (skipped.length) console.error(`Warning, not an error: these MCP servers are left out of the agent steps: ${skipped.join(', ')}`);
emit({ base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
