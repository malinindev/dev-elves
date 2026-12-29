# Members of a workspace

## Requirements

- **R1.** A member is an owner, an admin or a guest. The person who creates the workspace is its owner.
- **R2.** Owners and admins invite people by e-mail, with a role. Only an owner can invite an owner.
- **R3.** An invitation is valid for 7 days. Inviting the same address again replaces the invitation, and the 7 days start anew.
- **R4.** A person who accepts becomes a member with the role of the invitation. An invitation is accepted once, and only by the person with that address.
- **R5.** Somebody who is a member already cannot be invited.
- **R6.** An owner changes the role of anybody. An admin changes the roles of admins and guests, and makes nobody an owner.
- **R7.** An owner removes anybody, an admin removes admins and guests, and anybody can leave.
- **R8.** A workspace always has somebody who can act as its owner: the last owner cannot leave, be removed or get another role.
- **R9.** E-mail addresses are compared without regard to case.
- **R10.** The list shows the members first and then the open invitations, each by address. An invitation that has run out is not in it.
- **R11.** Every change of a member or an invitation is in the log, with who did it, what it was and when. A refused attempt is not.

## Acceptance examples

- **AE1.** Ann, the only owner, tries to leave: refused. She makes Bob an owner and leaves.
- **AE2.** An admin tries to make a guest an owner: refused, and nothing is in the log.
