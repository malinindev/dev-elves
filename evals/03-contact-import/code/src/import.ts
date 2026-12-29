import { parseCsv } from './csv.ts';

export type Contact = { email: string; name: string; phone: string; company: string };
type Fields = Partial<Contact> & { email: string };
export type Skipped = { row: number; reason: string };
export type Counts = { created: number; updated: number; skipped: Skipped[] };

const COLUMNS = ['email', 'name', 'phone', 'company'] as const;
const MAX_ROWS = 5000;

export class ImportError extends Error {}

/** The contacts of a workspace by e-mail address in lower case. */
export class Contacts {
  private byEmail = new Map<string, Contact>();

  find(email: string) {
    return this.byEmail.get(email.toLowerCase());
  }
  save(fields: Fields) {
    const known = this.find(fields.email);
    const given = Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
    const contact = { name: '', phone: '', company: '', ...known, ...given, email: known?.email ?? fields.email };
    this.byEmail.set(fields.email.toLowerCase(), contact);
  }
  all() {
    return [...this.byEmail.values()];
  }
}

function read(text: string): { rows: Fields[]; skipped: Skipped[] } {
  const [names = [], ...lines] = parseCsv(text);
  const columns = names.map(name => name.toLowerCase());
  if (!columns.includes('email')) throw new ImportError(`The file has no column "email". It has: ${names.join(', ')}`);
  if (lines.length > MAX_ROWS) throw new ImportError(`The file has more than ${MAX_ROWS} rows.`);

  const rows: Fields[] = [];
  const skipped: Skipped[] = [];
  for (const [at, values] of lines.entries()) {
    const row = at + 2;
    const fields = Object.fromEntries(COLUMNS.map(name => [name, values[columns.indexOf(name)] ?? ''])) as Contact;
    if (!fields.email) skipped.push({ row, reason: 'There is no e-mail address.' });
    else if (!/^[^\s@]+@[^\s@]+$/.test(fields.email)) skipped.push({ row, reason: `"${fields.email}" is not an e-mail address.` });
    else rows.push(fields);
  }
  return { rows, skipped };
}

/** What an import of this file would do. */
export function preview(text: string, contacts: Contacts): Counts {
  const { rows, skipped } = read(text);
  const updated = rows.filter(row => contacts.find(row.email)).length;
  return { created: rows.length - updated, updated, skipped };
}

export function importContacts(text: string, contacts: Contacts): Counts {
  const { rows, skipped } = read(text);
  let [created, updated] = [0, 0];
  for (const row of rows) {
    if (contacts.find(row.email)) updated += 1;
    else created += 1;
    contacts.save(row);
  }
  return { created, updated, skipped };
}
