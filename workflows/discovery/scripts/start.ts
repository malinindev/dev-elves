// Records the branch and the commit the run started on and the MCP servers the task links to.
import { execFileSync } from 'node:child_process';
import { emit, input } from 'archon:script';
import { noteOwnBranch } from '../../.shared/earlier-run.ts';
import { noteLinked } from '../../.shared/mcp.ts';

noteOwnBranch();
noteLinked(input('task'));
emit({ base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
