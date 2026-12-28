// Records the commit the run started on and the MCP servers the task links to.
import { execFileSync } from 'node:child_process';
import { emit, input } from 'archon:script';
import { noteLinked } from '../../.shared/mcp.ts';

noteLinked(input('task'));
emit({ base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
