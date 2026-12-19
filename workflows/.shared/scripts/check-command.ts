// Runs the project's own check commands (no LLM) and reports pass or fail.
// `fallback` runs when `command` is empty; `first`, when set and different, runs before it and
// must pass too. With none, the project configured no command: the step passes and says it did
// not run.
import { emit, input } from 'archon:script';
import { checkCommands, runChecks } from '../run-checks.ts';

emit(runChecks(checkCommands(input('first'), input('command').trim() || input('fallback')), input('label') || 'check'));
