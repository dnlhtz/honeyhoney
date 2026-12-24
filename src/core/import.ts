import { XMLParser } from 'fast-xml-parser';
import type { Tx } from './types.ts';
import { isValidIban, normalizeIban, parseAmount } from './format.ts';

export type ImportedTx = Omit<Tx, 'id' | 'accountId' | 'done'>;

export interface ImportResult {
  format: string;
  transactions: ImportedTx[];
}

/** Bankdateien kommen oft noch in Windows-1252. */
export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function importText(text: string): ImportResult {
  const body = text.replace(/^\uFEFF/, '').trimStart();
  let result: ImportResult;
  if (/<OFX>/i.test(body)) result = { format: 'OFX', transactions: readOfx(body) };
  else if (body.startsWith('<') && /BkToCstmr(Stmt|AcctRpt)/.test(body)) result = { format: 'CAMT', transactions: readCamt(body) };
  else if (/^:20:/m.test(body) && /^:6[01][FM]?:/m.test(body)) result = { format: 'MT940', transactions: readMt940(body) };
  else if (/^!Type:/im.test(body)) result = { format: 'QIF', transactions: readQif(body) };
  else result = { format: 'CSV', transactions: readCsv(body) };
  if (!result.transactions.length) throw new Error('In der Datei stehen keine Umsätze.');
  return result;
}

const isDay = (s: string): boolean => {
  const d = new Date(`${s}T12:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
};

export function parseDay(text: string): string | undefined {
  const s = text.trim();
  const iso = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(s);
  const german = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(s);
  const slash = /^(\d{1,2})\/(\d{1,2})[/'](\d{2}|\d{4})$/.exec(s);
  const year = (y: string) => (y.length === 2 ? `20${y}` : y);
  const out = german
    ? `${year(german[3]!)}-${german[2]!.padStart(2, '0')}-${german[1]!.padStart(2, '0')}`
    : slash
      ? `${year(slash[3]!)}-${slash[1]!.padStart(2, '0')}-${slash[2]!.padStart(2, '0')}`
      : iso ? `${iso[1]}-${iso[2]}-${iso[3]}` : undefined;
  return out && isDay(out) ? out : undefined;
}

export function parseCsv(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell.replace(/\r$/, '')]);
  return rows;
}

const HEADERS = {
  date: /^(buchungstag|buchungsdatum|buchung|datum|date|booking date)$/i,
  valueDate: /^(valuta|valutadatum|wertstellung|wertstellungstag|value date)$/i,
  amount: /^(betrag|umsatz|amount)( ?\(?(eur|€)\)?)?$/i,
  debit: /^(soll|ausgang|belastung)$/i,
  credit: /^(haben|eingang|gutschrift)$/i,
  name: /^(name|empfänger|auftraggeber|payee|gegenkonto name|zahlungsempfänger\*?r?i?n?|name zahlungsbeteiligter|beguenstigter\/zahlungspflichtiger|begünstigter\/zahlungspflichtiger|auftraggeber ?\/ ?(empfänger|begünstigter)|zahlungsbeteiligter)$/i,
  purpose: /^(verwendungszweck|zweck|purpose|beschreibung|memo|description)$/i,
  iban: /^(iban|kontonummer\/iban|kontonummer|iban zahlungsbeteiligter|konto)$/i,
  bookingText: /^(buchungstext|umsatzart|umsatztyp|art|type)$/i,
  currency: /^(währung|waehrung|currency)$/i,
} as const;

function readCsv(text: string): ImportedTx[] {
  for (const delimiter of [';', ',', '\t']) {
    const rows = parseCsv(text, delimiter);
    const head = rows.findIndex((r) => r.some((c) => HEADERS.date.test(c.trim())) && r.some((c) => HEADERS.amount.test(c.trim()) || HEADERS.debit.test(c.trim())));
    if (head < 0) continue;
    const columns = Object.fromEntries(
      Object.entries(HEADERS).map(([key, re]) => [key, rows[head]!.findIndex((c) => re.test(c.trim()))]),
    ) as Record<keyof typeof HEADERS, number>;
    const at = (row: string[], key: keyof typeof HEADERS) => (columns[key] < 0 ? '' : (row[columns[key]] ?? '').trim());
    return rows.slice(head + 1).flatMap((row) => {
      const date = parseDay(at(row, 'date'));
      const credit = parseAmount(at(row, 'credit'));
      const debit = parseAmount(at(row, 'debit'));
      const amount = parseAmount(at(row, 'amount')) ?? (credit ? credit : debit !== undefined ? -Math.abs(debit) : undefined);
      if (!date || amount === undefined) return [];
      const iban = normalizeIban(at(row, 'iban'));
      return [tidy({
        date, amount,
        valueDate: parseDay(at(row, 'valueDate')) ?? date,
        currency: /^[A-Z]{3}$/.test(at(row, 'currency')) ? at(row, 'currency') : 'EUR',
        name: at(row, 'name'),
        purpose: at(row, 'purpose'),
        iban: isValidIban(iban) ? iban : undefined,
        bookingText: at(row, 'bookingText'),
      })];
    });
  }
  throw new Error('Das Format wurde nicht erkannt. CSV-Dateien brauchen eine Kopfzeile mit mindestens „Datum“ und „Betrag“.');
}

function readQif(text: string): ImportedTx[] {
  return text.split(/^\^\s*$/m).flatMap((block) => {
    const get = (key: string) => new RegExp(`^${key}(.*)$`, 'm').exec(block)?.[1]?.trim() ?? '';
    const date = parseDay(get('D').replace(/\s/g, ''));
    // QIF schreibt Beträge englisch, also mit Komma als Tausendertrenner.
    const raw = get('T');
    const amount = parseAmount(/,\d{3}(\D|$)/.test(raw) ? raw.replace(/,/g, '') : raw);
    if (!date || amount === undefined) return [];
    return [tidy({ date, valueDate: date, amount, currency: 'EUR', name: get('P'), purpose: get('M') })];
  });
}

function readOfx(text: string): ImportedTx[] {
  const currency = /<CURDEF>\s*([A-Z]{3})/i.exec(text)?.[1] ?? 'EUR';
  const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  return text.split(/<STMTTRN>/i).slice(1).flatMap((raw) => {
    const block = raw.split(/<\/STMTTRN>/i)[0]!;
    // OFX 1 schließt Felder nicht, darum bis zum nächsten "<" oder Zeilenende lesen.
    const get = (tag: string) => unescape(new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i').exec(block)?.[1]?.trim() ?? '');
    const date = parseDay(get('DTPOSTED'));
    const amount = parseAmount(get('TRNAMT'));
    if (!date || amount === undefined) return [];
    return [tidy({ date, valueDate: parseDay(get('DTAVAIL')) ?? date, amount, currency, name: get('NAME'), purpose: get('MEMO') })];
  });
}

function readMt940(text: string): ImportedTx[] {
  // Fortsetzungszeilen gehören zum Feld davor.
  const fields: [string, string][] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^:(\d{2}[A-Z]?):(.*)$/.exec(line);
    if (m) fields.push([m[1]!, m[2]!]);
    else if (fields.length && line !== '-') fields.at(-1)![1] += line.startsWith('?') || fields.at(-1)![0] === '86' ? line : `\n${line}`;
  }
  const out: ImportedTx[] = [];
  let currency = 'EUR';
  fields.forEach(([tag, value], i) => {
    if (tag === '60F' || tag === '60M') currency = /^[CD]\d{6}([A-Z]{3})/.exec(value)?.[1] ?? currency;
    if (tag !== '61') return;
    const m = /^(\d{2})(\d{2})(\d{2})(\d{4})?(R?[CD])[A-Z]?(\d+,\d*)/.exec(value);
    if (!m) return;
    const valueDate = `20${m[1]}-${m[2]}-${m[3]}`;
    let date = m[4] ? `20${m[1]}-${m[4].slice(0, 2)}-${m[4].slice(2)}` : valueDate;
    // Der Buchungstag steht ohne Jahr da und kann über den Jahreswechsel liegen.
    const gap = Date.parse(date) - Date.parse(valueDate);
    if (Math.abs(gap) > 183 * 86_400_000) date = `${Number(date.slice(0, 4)) + (gap > 0 ? -1 : 1)}${date.slice(4)}`;
    const amount = parseAmount(m[6]!)! * (m[5] === 'D' || m[5] === 'RC' ? -1 : 1);
    const info = fields[i + 1]?.[0] === '86' ? fields[i + 1]![1] : '';
    const sub = new Map<string, string>();
    for (const s of info.matchAll(/\?(\d{2})([^?]*)/g)) sub.set(s[1]!, s[2]!);
    const join = (from: number, to: number) => {
      let s = '';
      for (let n = from; n <= to; n++) s += sub.get(String(n)) ?? '';
      return s;
    };
    const purpose = sub.size ? join(20, 29) + join(60, 63) : info;
    const iban = normalizeIban(sub.get('31') ?? '');
    const tagOf = (key: string) => new RegExp(`${key}\\+(.*?)(?=(?:EREF|KREF|MREF|CRED|DEBT|SVWZ|ABWA|ABWE)\\+|$)`).exec(purpose)?.[1]?.trim();
    if (!isDay(date)) return;
    out.push(tidy({
      date, valueDate, amount, currency,
      name: join(32, 33),
      purpose: tagOf('SVWZ') ?? purpose,
      iban: isValidIban(iban) ? iban : undefined,
      bic: sub.get('30'),
      bookingText: sub.get('00'),
      endToEndId: tagOf('EREF'),
      mandateId: tagOf('MREF'),
      creditorId: tagOf('CRED'),
    }));
  });
  return out;
}

// XML ohne Typen: Die Struktur kommt von der Bank und wird Feld für Feld abgefragt.
type Node = Record<string, unknown>;
const list = (v: unknown): Node[] => (v === undefined || v === '' ? [] : Array.isArray(v) ? v : [v as Node]);
const dig = (node: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((n, key) => {
    const first = Array.isArray(n) ? n[0] : n;
    return first && typeof first === 'object' ? (first as Node)[key] : undefined;
  }, node);
const text = (node: unknown, path: string): string | undefined => {
  const v = dig(node, path);
  const first = Array.isArray(v) ? v[0] : v;
  if (first && typeof first === 'object') return (first as Node)['#text'] as string | undefined;
  return first === undefined || first === '' ? undefined : String(first);
};

function readCamt(xml: string): ImportedTx[] {
  const root = new XMLParser({ removeNSPrefix: true, ignoreAttributes: false, parseTagValue: false, attributeNamePrefix: '@' }).parse(xml);
  const doc = dig(root, 'Document.BkToCstmrStmt') ?? dig(root, 'Document.BkToCstmrAcctRpt');
  const statements = [...list(dig(doc, 'Stmt')), ...list(dig(doc, 'Rpt'))];
  return statements.flatMap((s) => list(s.Ntry)).flatMap((entry) => {
    const date = parseDay(text(entry, 'BookgDt.Dt') ?? text(entry, 'BookgDt.DtTm') ?? '');
    if (!date) return [];
    const valueDate = parseDay(text(entry, 'ValDt.Dt') ?? text(entry, 'ValDt.DtTm') ?? '') ?? date;
    // Bei Stornos kennzeichnet CdtDbtInd schon die Richtung der Stornobuchung selbst.
    const sign = (node: unknown) => (text(node, 'CdtDbtInd') === 'DBIT' ? -1 : 1);
    const details = list(dig(entry, 'NtryDtls')).flatMap((d) => list(d.TxDtls));
    const amountOf = (d: Node) => parseAmount(text(d, 'Amt') ?? text(d, 'AmtDtls.TxAmt.Amt') ?? '');
    const total = parseAmount(text(entry, 'Amt') ?? '');
    if (total === undefined) return [];
    // Sammler nur auflösen, wenn die Einzelbeträge zusammen den gebuchten Betrag ergeben.
    const exact = details.length > 1 && details.reduce((sum, d) => sum + (amountOf(d) ?? Number.NaN), 0) === total;
    const rows: [Node | undefined, number][] = exact ? details.map((d) => [d, amountOf(d)!]) : [[details.length === 1 ? details[0] : undefined, total]];
    return rows.map(([d, value]) => {
      const amount = value * sign(entry);
      const side = amount < 0 ? 'Cdtr' : 'Dbtr';
      const purposes = d && dig(d, 'RmtInf.Ustrd');
      return tidy({
        date, valueDate, amount,
        currency: String(dig(entry, 'Amt.@Ccy') ?? 'EUR'),
        name: text(d, `RltdPties.${side}.Nm`) ?? text(d, `RltdPties.${side}.Pty.Nm`) ?? '',
        purpose: (Array.isArray(purposes) ? purposes.join('') : (purposes as string | undefined)) ?? text(entry, 'AddtlNtryInf') ?? '',
        iban: text(d, `RltdPties.${side}Acct.Id.IBAN`),
        bic: text(d, `RltdAgts.${side}Agt.FinInstnId.BIC`) ?? text(d, `RltdAgts.${side}Agt.FinInstnId.BICFI`),
        bookingText: text(entry, 'AddtlNtryInf'),
        endToEndId: text(d, 'Refs.EndToEndId'),
        mandateId: text(d, 'Refs.MndtId'),
        creditorId: text(d, 'RltdPties.Cdtr.Id.PrvtId.Othr.Id'),
      });
    });
  });
}

function tidy(tx: ImportedTx): ImportedTx {
  const out = Object.fromEntries(Object.entries(tx).filter(([, v]) => v !== undefined && v !== '')) as Partial<ImportedTx>;
  if (out.endToEndId === 'NOTPROVIDED') delete out.endToEndId;
  return { ...out, name: tx.name.replace(/\s+/g, ' ').trim(), purpose: tx.purpose.replace(/\s+/g, ' ').trim() } as ImportedTx;
}

const fingerprint = (t: Pick<Tx, 'date' | 'amount' | 'purpose'>): string => `${t.date}|${t.amount}|${t.purpose.replace(/\W/g, '').toLowerCase().slice(0, 60)}`;

/** Lässt weg, was schon da ist. Zwei gleiche Buchungen am selben Tag bleiben zwei. */
export function withoutKnown(incoming: ImportedTx[], existing: Tx[]): ImportedTx[] {
  const known = new Map<string, number>();
  for (const t of existing) known.set(fingerprint(t), (known.get(fingerprint(t)) ?? 0) + 1);
  return incoming.filter((t) => {
    const left = known.get(fingerprint(t)) ?? 0;
    if (left) known.set(fingerprint(t), left - 1);
    return !left;
  });
}
