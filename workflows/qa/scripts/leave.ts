// Archon deletes the checkout of a run that went well, unless a commit in it is on no remote, and /elf-qa also
// checks commits that are not pushed yet. They are safe on the user's own branch, so the checkout lets go of
// them: it ends on the commit the change starts from, and the branch Archon made for this run goes. A project's git
// hook on a checkout is not wanted here.
import { emit, input } from 'archon:script';
import { cleanUp, currentBranch, git } from '../../.shared/git-stack.ts';

const own = currentBranch();
git('-c', 'core.hooksPath=/dev/null', 'checkout', '--quiet', '--detach', input('base'));
// What only the .gitignore of the change left out.
cleanUp();
if (own) git('branch', '--quiet', '-D', own);
emit({ left: own });
