// Takes back what the run changed in its checkout, or Archon would keep it: a formatter that writes, a
// dev server that rewrites a file git tracks. Archon made it for this run alone
// (`worktree.enabled`), so nothing in it is work.
import { emit } from 'archon:script';
import { cleanUp, isClean } from '../git-stack.ts';

cleanUp();
emit({ clean: isClean() });
