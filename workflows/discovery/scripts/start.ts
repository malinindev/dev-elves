// Records the commit the run started on and gives the brief writer its research tools.
import { execFileSync } from 'node:child_process';
import { emit } from 'archon:script';
import { writeResearchMcp } from '../../.shared/research-mcp.ts';

writeResearchMcp();
emit({ base: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() });
