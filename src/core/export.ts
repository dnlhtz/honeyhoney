import { strToU8, zipSync } from 'fflate';
import type { Account, Category, Tx } from './types.ts';
import { formatDate, plainAmount } from './format.ts';
import { parts } from './categories.ts';

export type ExportFormat = 'csv' | 'xlsx' | 'camt' | 'mt940' | 'ofx';

export const EXPORT_FORMATS: Record<ExportFormat, { label: string; extension: string }> = {
  csv: { label: 'CSV', extension: 'csv' },
  xlsx: { label: 'Excel', extension: 'xlsx' },
  camt: { label: 'CAMT.053', extension: 'xml' },
  mt940: { label: 'MT940', extension: 'sta' },
  ofx: { label: 'OFX', extension: 'ofx' },
};

export interface ExportInput {
  transactions: Tx[];
  accounts: Account[];
  categories: Category[];
  /** Saldo je Konto nach dem letzten Umsatz der Auswahl, sofern bekannt. */
  closing?: Map<string, number>;
}

export function exportTransactions(format: ExportFormat, input: ExportInput): Uint8Array {
  const transactions = [...input.transactions].sort((a, b) => a.date.localeCompare(b.date));
  const data = { ...input, transactions };
  switch (format) {
    case 'csv': return strToU8(`\uFEFF${csv(data)}`);
    case 'xlsx': return xlsx(data);
    case 'camt': return strToU8(camt(data));
    case 'mt940': return strToU8(mt940(data));
    case 'ofx': return strToU8(ofx(data));
  }
}

const COLUMNS = ['Datum', 'Wertstellung', 'Konto', 'Name', 'IBAN', 'Verwendungszweck', 'Buchungstext', 'Kategorie', 'Betrag', 'Währung', 'Notiz', 'Erledigt'];

/** Aufgeteilte Umsätze ergeben eine Zeile je Teil, damit die Kategoriesummen stimmen. */
function table({ transactions, accounts, categories }: ExportInput): { tx: Tx; cells: string[]; amount: number }[] {
  const account = new Map(accounts.map((a) => [a.id, a.name]));
  const category = new Map(categories.map((c) => [c.id, c.name]));
  return transactions.flatMap((tx) =>
    parts(tx).map((p) => ({
      tx,
      amount: p.amount,
      cells: [
        formatDate(tx.date), formatDate(tx.valueDate), account.get(tx.accountId) ?? '', tx.name, tx.iban ?? '', tx.purpose,
        tx.bookingText ?? '', category.get(p.categoryId ?? '') ?? '', plainAmount(p.amount), tx.currency, tx.note ?? '', tx.done ? 'ja' : '',
      ],
    })),
  );
}

function csv(input: ExportInput): string {
  const cell = (s: string, column: number) => {
    // Texte wie "=HYPERLINK(…)" im Verwendungszweck würde Excel sonst als Formel ausführen.
    const safe = column !== 8 && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[;"\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return [COLUMNS, ...table(input).map((r) => r.cells)].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}

const xml = (s: string): string =>
  s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const serial = (iso: string): number => Math.round(Date.parse(`${iso}T00:00:00Z`) / 86_400_000) + 25_569;

function xlsx(input: ExportInput): Uint8Array {
  const string = (s: string, style = 0) => `<c t="inlineStr" s="${style}"><is><t xml:space="preserve">${xml(s)}</t></is></c>`;
  const rows = table(input).map(({ tx, cells, amount }) =>
    `<row>${cells.map((c, i) =>
      i === 0 ? `<c s="2"><v>${serial(tx.date)}</v></c>` : i === 1 ? `<c s="2"><v>${serial(tx.valueDate)}</v></c>` : i === 8 ? `<c s="1"><v>${amount / 100}</v></c>` : string(c),
    ).join('')}</row>`);
  const widths = [12, 13, 20, 30, 26, 50, 20, 22, 12, 9, 24, 9].map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006';
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return zipSync({
    '[Content_Types].xml': strToU8(`${head}<Types xmlns="${pkg}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>`),
    '_rels/.rels': strToU8(`${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Umsätze" sheetId="1" r:id="rId1"/></sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`${head}<Relationships xmlns="${pkg}/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(`${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf/><xf numFmtId="4" applyNumberFormat="1"/><xf numFmtId="14" applyNumberFormat="1"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`),
    'xl/worksheets/sheet1.xml': strToU8(`${head}<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData><row>${COLUMNS.map((c) => string(c, 3)).join('')}</row>${rows.join('')}</sheetData></worksheet>`),
  });
}

interface Statement {
  account: Account;
  transactions: Tx[];
  opening: number;
  closing: number;
  from: string;
  to: string;
}

function statements({ transactions, accounts, closing }: ExportInput): Statement[] {
  return accounts.flatMap((account) => {
    const own = transactions.filter((t) => t.accountId === account.id);
    if (!own.length) return [];
    const sum = own.reduce((s, t) => s + t.amount, 0);
    const end = closing?.get(account.id) ?? sum;
    return [{ account, transactions: own, opening: end - sum, closing: end, from: own[0]!.date, to: own.at(-1)!.date }];
  });
}

const dotted = (cents: number): string => plainAmount(Math.abs(cents)).replace(',', '.');
const indicator = (cents: number): string => (cents < 0 ? 'DBIT' : 'CRDT');

function camt(input: ExportInput): string {
  const now = new Date().toISOString().slice(0, 19);
  const balance = (code: string, amount: number, day: string, ccy: string) =>
    `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="${ccy}">${dotted(amount)}</Amt><CdtDbtInd>${indicator(amount)}</CdtDbtInd><Dt><Dt>${day}</Dt></Dt></Bal>`;
  const entry = (t: Tx) => {
    const side = t.amount < 0 ? 'Cdtr' : 'Dbtr';
    const parties = `${t.name ? `<${side}><Nm>${xml(t.name.slice(0, 70))}</Nm></${side}>` : ''}${t.iban ? `<${side}Acct><Id><IBAN>${t.iban}</IBAN></Id></${side}Acct>` : ''}`;
    const purpose = (t.purpose.match(/.{1,140}/gs) ?? []).map((p) => `<Ustrd>${xml(p)}</Ustrd>`).join('');
    return `<Ntry><Amt Ccy="${t.currency}">${dotted(t.amount)}</Amt><CdtDbtInd>${indicator(t.amount)}</CdtDbtInd><Sts>BOOK</Sts><BookgDt><Dt>${t.date}</Dt></BookgDt><ValDt><Dt>${t.valueDate}</Dt></ValDt><BkTxCd><Prtry><Cd>NTRF</Cd></Prtry></BkTxCd><NtryDtls><TxDtls><Refs><EndToEndId>${xml((t.endToEndId ?? 'NOTPROVIDED').slice(0, 35))}</EndToEndId></Refs>${parties ? `<RltdPties>${parties}</RltdPties>` : ''}${purpose ? `<RmtInf>${purpose}</RmtInf>` : ''}</TxDtls></NtryDtls>${t.bookingText ? `<AddtlNtryInf>${xml(t.bookingText)}</AddtlNtryInf>` : ''}</Ntry>`;
  };
  const body = statements(input).map((s, i) => {
    const id = s.account.iban ? `<IBAN>${s.account.iban}</IBAN>` : `<Othr><Id>${xml(s.account.id.slice(0, 34))}</Id></Othr>`;
    return `<Stmt><Id>${i + 1}</Id><CreDtTm>${now}</CreDtTm><FrToDt><FrDtTm>${s.from}T00:00:00</FrDtTm><ToDtTm>${s.to}T23:59:59</ToDtTm></FrToDt><Acct><Id>${id}</Id><Ccy>${s.account.currency}</Ccy></Acct>${balance('OPBD', s.opening, s.from, s.account.currency)}${balance('CLBD', s.closing, s.to, s.account.currency)}${s.transactions.map(entry).join('')}</Stmt>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><GrpHdr><MsgId>HONEYHONEY</MsgId><CreDtTm>${now}</CreDtTm></GrpHdr>${body.join('')}</BkToCstmrStmt></Document>\n`;
}

function mt940(input: ExportInput): string {
  const day = (iso: string) => iso.slice(2).replace(/-/g, '');
  const amount = (cents: number) => plainAmount(Math.abs(cents));
  const dc = (cents: number) => (cents < 0 ? 'D' : 'C');
  const plain = (s: string) => s.replace(/[?\r\n]/g, ' ');
  return statements(input).map((s, i) => {
    const lines = [':20:HONEYHONEY', `:25:${s.account.iban ?? s.account.id.slice(0, 35)}`, `:28C:${i + 1}/1`, `:60F:${dc(s.opening)}${day(s.from)}${s.account.currency}${amount(s.opening)}`];
    for (const t of s.transactions) {
      lines.push(`:61:${day(t.valueDate)}${t.date.slice(5).replace('-', '')}${dc(t.amount)}${amount(t.amount)}NTRFNONREF`);
      const purpose = `${t.endToEndId ? `EREF+${t.endToEndId}` : ''}SVWZ+${t.purpose}`;
      const chunks = (plain(purpose).match(/.{1,27}/gs) ?? []).slice(0, 14);
      const names = plain(t.name).match(/.{1,27}/gs)?.slice(0, 2) ?? [];
      const info = [
        `${t.amount < 0 ? '177' : '166'}?00${plain(t.bookingText ?? '').slice(0, 27)}`,
        ...chunks.map((c, n) => `?${n < 10 ? 20 + n : 50 + n}${c}`),
        t.bic ? `?30${t.bic}` : '', t.iban ? `?31${t.iban}` : '',
        ...names.map((c, n) => `?${32 + n}${c}`),
      ].join('');
      lines.push(...(`:86:${info}`.match(/.{1,65}/gs) ?? []));
    }
    lines.push(`:62F:${dc(s.closing)}${day(s.to)}${s.account.currency}${amount(s.closing)}`, '-');
    return lines.join('\r\n');
  }).join('\r\n') + '\r\n';
}

function ofx(input: ExportInput): string {
  const day = (iso: string) => iso.replace(/-/g, '');
  const body = statements(input).map((s, i) => {
    const bank = s.account.iban?.startsWith('DE') ? s.account.iban.slice(4, 12) : '0';
    const number = (s.account.iban?.slice(12) ?? s.account.id).slice(0, 22);
    const rows = s.transactions.map((t) =>
      `<STMTTRN><TRNTYPE>${t.amount < 0 ? 'DEBIT' : 'CREDIT'}</TRNTYPE><DTPOSTED>${day(t.date)}</DTPOSTED><TRNAMT>${t.amount < 0 ? '-' : ''}${dotted(t.amount)}</TRNAMT><FITID>${xml(t.id)}</FITID><NAME>${xml(t.name.slice(0, 32))}</NAME><MEMO>${xml(t.purpose.slice(0, 255))}</MEMO></STMTTRN>`);
    return `<STMTTRNRS><TRNUID>${i + 1}</TRNUID><STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><STMTRS><CURDEF>${s.account.currency}</CURDEF><BANKACCTFROM><BANKID>${bank}</BANKID><ACCTID>${xml(number)}</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM><BANKTRANLIST><DTSTART>${day(s.from)}</DTSTART><DTEND>${day(s.to)}</DTEND>${rows.join('')}</BANKTRANLIST><LEDGERBAL><BALAMT>${s.closing < 0 ? '-' : ''}${dotted(s.closing)}</BALAMT><DTASOF>${day(s.to)}</DTASOF></LEDGERBAL></STMTRS></STMTTRNRS>`;
  });
  const now = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<?OFX OFXHEADER="200" VERSION="211" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>\n<OFX><SIGNONMSGSRSV1><SONRS><STATUS><CODE>0</CODE><SEVERITY>INFO</SEVERITY></STATUS><DTSERVER>${now}</DTSERVER><LANGUAGE>GER</LANGUAGE></SONRS></SIGNONMSGSRSV1><BANKMSGSRSV1>${body.join('')}</BANKMSGSRSV1></OFX>\n`;
}
