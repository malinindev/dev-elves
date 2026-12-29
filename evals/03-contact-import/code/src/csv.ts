/** Rows of values, without the empty lines. A quote opens a quoted value only at its start; anywhere else it is a character. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  let wasQuoted = false;
  const endValue = () => {
    row.push(wasQuoted ? value : value.trim());
    value = '';
    wasQuoted = false;
  };
  const endRow = () => {
    const empty = !row.length && !wasQuoted && !value.trim();
    endValue();
    if (!empty) rows.push(row);
    row = [];
  };
  const source = text.replace(/^\uFEFF/, '');
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at] as string;
    if (quoted) {
      if (char !== '"') value += char;
      else if (source[at + 1] === '"') {
        value += '"';
        at += 1;
      } else quoted = false;
    } else if (char === '"' && !value.trim() && !wasQuoted) {
      quoted = wasQuoted = true;
      value = '';
    } else if (char === ',') endValue();
    else if (char === '\n') endRow();
    else if (char === '\r' && source[at + 1] === '\n') continue;
    // Behind the closing quote there may be spaces, which are not of the value.
    else if (!wasQuoted || char.trim()) value += char;
  }
  if (value || wasQuoted || row.length) endRow();
  return rows;
}
