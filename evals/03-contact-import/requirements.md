# Import contacts from a CSV file

A person uploads a CSV file, sees a preview of what will happen, and confirms.

## Requirements

- **R1.** The first line names the columns. `email` is required; `name`, `phone` and `company` are optional. Their order and the case of their names do not matter. Other columns are ignored.
- **R2.** Values may be in double quotes. Inside quotes, everything belongs to the value, a comma and a line break too, and `""` is one quote.
- **R3.** Lines may end with `\n` or `\r\n`. Empty lines are skipped. A mark of the byte order at the start of the file is ignored.
- **R4.** Spaces around a value are cut, but for those inside its quotes.
- **R5.** A row without an e-mail address, or with one that has no `@` between two parts, is not imported. It is listed with its row number and the reason. The row with the column names is row 1, and empty lines are not counted.
- **R6.** A contact is known by its e-mail address, without regard to case. A row for a known contact updates it, any other row creates one.
- **R7.** An empty value never clears what the contact has already.
- **R8.** The preview changes nothing.
- **R9.** The preview says how many contacts will be created, how many updated and how many rows are not imported. After the import, the result has the same three numbers.
- **R10.** When an address is in the file more than once, the later row counts as an update of the contact.
- **R11.** A file with more than 5000 rows below the column names is refused, before anything is imported.
- **R12.** A file without the column `email` is refused, with the names of the columns it has.

## Acceptance examples

- **AE1.** A file with one new address, one known address and one row without an address: the preview says 1 created, 1 updated, 1 not imported.
- **AE2.** `"Smith, Ann",ann@example.com` under `name,email` gives a contact with the name `Smith, Ann`.
