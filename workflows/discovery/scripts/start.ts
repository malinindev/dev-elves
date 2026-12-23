// Records the commit the run started on and gives the agent steps their MCP servers.
import { execFileSync } from 'node:child_process';
import { emit, input } from 'archon:script';
import { writeStepMcp } from '../../.shared/mcp.ts';

const without = await writeStepMcp(input('task'));
if (without) console.error(`Warning, not an error: ${without}`);
emit({ base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
