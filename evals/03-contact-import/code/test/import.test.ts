import { describe, expect, test } from 'bun:test';
import { Contacts, importContacts, preview } from '../src/import.ts';

function known() {
  const contacts = new Contacts();
  contacts.save({ email: 'Ann@example.com', name: 'Ann', phone: '123' });
  return contacts;
}

test('columns in any order and case, others ignored', () => {
  const contacts = new Contacts();
  importContacts('Company,EMAIL,Notes\nAcme,bob@example.com,hi', contacts);
  expect(contacts.all()).toEqual([{ email: 'bob@example.com', name: '', phone: '', company: 'Acme' }]);
});

test('quoted values', () => {
  const contacts = new Contacts();
  importContacts('\uFEFF\r\nname,email\r\n"Smith, Ann" ,ann@example.com\r\n\r\n"The ""Boss""\r\nBob", bob@example.com \r\n', contacts);
  expect(contacts.all().map(({ name, email }) => [name, email])).toEqual([['Smith, Ann', 'ann@example.com'], ['The "Boss"\r\nBob', 'bob@example.com']]);
});

test('an empty value keeps what is there', () => {
  const contacts = known();
  importContacts('email,name,phone\nann@EXAMPLE.com,Ann Lee,', contacts);
  expect(contacts.all()).toEqual([{ email: 'Ann@example.com', name: 'Ann Lee', phone: '123', company: '' }]);
});

describe('the preview', () => {
  const file = 'email,name\nnew@example.com,New\nANN@example.com,Ann\n\n,Nobody\nnot-an-address,X';
  test('has the numbers of the import and changes nothing', () => {
    const contacts = known();
    const before = structuredClone(contacts.all());
    const planned = preview(file, contacts);
    expect(planned).toEqual({
      created: 1,
      updated: 1,
      skipped: [{ row: 4, reason: 'There is no e-mail address.' }, { row: 5, reason: '"not-an-address" is not an e-mail address.' }],
    });
    expect(contacts.all()).toEqual(before);
    expect(importContacts(file, contacts)).toEqual(planned);
  });
});

test('an address that is there twice is one contact', () => {
  const contacts = new Contacts();
  expect(importContacts('email,name\na@example.com,A\nA@example.com,B', contacts)).toMatchObject({ created: 1, updated: 1 });
  expect(contacts.all()).toMatchObject([{ name: 'B' }]);
});

test('files that are refused', () => {
  const contacts = new Contacts();
  expect(() => importContacts('name,phone\nA,1', contacts)).toThrow('It has: name, phone');
  expect(() => importContacts(`email\n${'a@example.com\n'.repeat(5001)}`, contacts)).toThrow('more than 5000');
  expect(contacts.all()).toEqual([]);
});
