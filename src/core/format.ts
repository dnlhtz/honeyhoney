const money = new Map<string, Intl.NumberFormat>();

export function formatMoney(cents: number, currency = 'EUR'): string {
  let f = money.get(currency);
  if (!f) {
    try {
      f = new Intl.NumberFormat('de-DE', { style: 'currency', currency });
    } catch {
      f = new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    }
    money.set(currency, f);
  }
  return f.format(cents / 100).replace('-', '−');
}

/** 1234 -> "12,34", ohne Tausenderpunkte: für Eingabefelder und CSV. */
export function plainAmount(cents: number): string {
  const abs = Math.abs(cents);
  return `${cents < 0 ? '-' : ''}${Math.floor(abs / 100)},${String(abs % 100).padStart(2, '0')}`;
}

/** Liest "1.234,56", "1234.56", "-12", "12,5 €". Liefert undefined, wenn es kein Betrag ist. */
export function parseAmount(text: string): number | undefined {
  let s = text.trim().replace(/(EUR|€)/gi, '').replace(/[\s\u00a0']/g, '').replace(/[−–]/g, '-');
  let sign = 1;
  if (/^[+-]/.test(s)) {
    if (s[0] === '-') sign = -1;
    s = s.slice(1);
  } else if (/[+-]$/.test(s)) {
    if (s.endsWith('-')) sign = -1;
    s = s.slice(0, -1);
  }
  if (!/^\d[\d.,]*$/.test(s)) return undefined;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let sep = Math.max(lastComma, lastDot);
  // Nur Punkte in Dreiergruppen sind im Deutschen Tausenderpunkte: "1.234" ist 1234 Euro.
  if (lastComma < 0 && /^\d{1,3}(\.\d{3})+$/.test(s)) sep = -1;
  const whole = (sep < 0 ? s : s.slice(0, sep)).replace(/[.,]/g, '');
  const frac = sep < 0 ? '' : s.slice(sep + 1);
  if (frac.length > 2 && /[1-9]/.test(frac.slice(2))) return undefined;
  return sign * (Number(whole || '0') * 100 + Number(frac.slice(0, 2).padEnd(2, '0')));
}

export const toCents = (value: number): number => Math.round(value * 100);

export function formatDate(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}.${m}.${y}`;
}

export const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

export function formatIban(iban: string): string {
  return iban.replace(/\s/g, '').replace(/(.{4})(?=.)/g, '$1 ');
}

export const normalizeIban = (s: string): string => s.replace(/\s/g, '').toUpperCase();

export function isValidIban(input: string): boolean {
  const iban = normalizeIban(input);
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  if (iban.startsWith('DE') && iban.length !== 22) return false;
  return ibanRemainder(iban.slice(4) + iban.slice(0, 4)) === 1;
}

function ibanRemainder(s: string): number {
  let rest = 0;
  for (const c of s) {
    const digits = /\d/.test(c) ? c : String(c.charCodeAt(0) - 55);
    for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  }
  return rest;
}

export function makeGermanIban(bankCode: string, accountNumber: string): string {
  const bban = bankCode + accountNumber.padStart(10, '0');
  const check = 98 - ibanRemainder(`${bban}DE00`);
  return `DE${String(check).padStart(2, '0')}${bban}`;
}
