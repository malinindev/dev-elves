// Records the commit the run started on and gives the agent steps their MCP servers.
import { execFileSync } from 'node:child_process';
import { emit } from 'archon:script';
import { writeStepMcp } from '../../.shared/mcp.ts';

const without = writeStepMcp();
if (without) console.error(`Warning, not an error: ${without}`);
emit({ base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
