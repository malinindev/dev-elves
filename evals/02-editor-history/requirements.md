# Undo and redo in the note editor

## Requirements

- **R1.** Undo takes back the last step, redo makes it again. Both do nothing when there is nothing to undo or redo.
- **R2.** Letters typed one after another are one step.
- **R3.** A pause of a second or more between two letters starts a new step.
- **R4.** A space or a new line ends the step it is typed in: the next word is a step of its own.
- **R5.** Letters deleted one after another with Backspace are one step, under the same one-second rule. Typing and deleting are never in one step.
- **R6.** Pasting, cutting and making text bold are each a step of their own.
- **R7.** Undo puts the cursor where it stood before the step, redo where it stood after it.
- **R8.** A new change after an undo clears everything that could be redone.
- **R9.** The history keeps the last 200 steps. The oldest is dropped first.
- **R10.** Moving the cursor to another place ends the step, also when the letters typed before and after it are less than a second apart.
- **R11.** The buttons Undo and Redo are disabled when there is nothing to undo or redo.
- **R12.** Opening another note starts with an empty history.

## Acceptance examples

- **AE1.** Typing `hello world` without a pause and pressing Undo once leaves `hello `. A second Undo leaves an empty note.
- **AE2.** Typing `ab`, waiting two seconds, typing `c`, Undo: the note says `ab`.

## Out of scope

Selections: the cursor is one position. Two people in one note.
