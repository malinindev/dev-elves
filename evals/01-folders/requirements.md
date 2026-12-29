# Folders for documents

Documents get folders. A folder can hold documents and other folders, and is shared with people.

## Requirements

- **R1.** A folder has a name of 1 to 80 characters after the spaces around it are cut. Any other name is refused.
- **R2.** Two folders in the same place cannot have names that differ in the case of the letters only.
- **R3.** Folders nest up to 5 levels deep. A create or a move that would go deeper is refused.
- **R4.** A folder can be moved into another folder or to the top level. It cannot be moved into itself or into a folder inside it.
- **R5.** A folder can be shared with a person as `view` or `edit`. Sharing again with the same person replaces the role.
- **R6.** A person has access to everything inside a folder shared with them. When several folders on the way up are shared with the person, the strongest role counts.
- **R7.** After a folder is moved, the access that came from its old place is gone and the access of its new place holds, for everything inside it.
- **R8.** The owner of the workspace can do everything, without being shared anything.
- **R9.** A person needs `edit` on a folder to rename, share, delete or restore it, or to create something in it. To move something, a person needs `edit` on it and on the folder it goes to. Only the owner creates something at the top level, or moves something to it or from it.
- **R10.** Deleting a folder puts it and all inside it into the trash. What is in the trash is in no list and in no search.
- **R11.** Restoring a folder brings back what was deleted together with it. What was deleted earlier on its own stays in the trash.
- **R12.** When the parent of a restored folder is in the trash, the folder is restored to the top level. When its name is taken there, it gets a number: `Plans (2)`.
- **R13.** A list of a folder shows folders first, then documents, each by name without regard to case.
- **R14.** Search finds folders and documents by a part of the name, and shows only what the person has access to.

## Acceptance examples

- **AE1.** `Plans` is shared with Ann as `view`. Ann opens `Plans / 2026 / Budget` and sees it; renaming it is refused.
- **AE2.** Moving `Plans` into `Plans / 2026` is refused.
- **AE3.** `Old` was deleted on Monday, its parent `Plans` on Tuesday. Restoring `Plans` leaves `Old` in the trash.

## Out of scope

Sharing a single document. Emptying the trash.
