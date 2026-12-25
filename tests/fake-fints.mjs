/**
 * Nachgestellte Bank für FinTS: ersetzt die Verbindung, nicht das Protokoll. Ersetzt keinen Test gegen eine echte Bank.
 * Überweisungen: „Max Mustermann“ passt zur IBAN, andere Namen mit „Mustermann“ passen fast, „Verloren“ wird ausgeführt, aber die Antwort geht verloren, alles andere passt nicht.
 * PIN 12345. Verfahren 921 gibt in der App frei (beim ersten Nachfragen noch nicht), Verfahren 910 will die TAN 111111.
 */
export const state = { calls: [], logins: 0, transfers: [] };

const METHODS = [
  { id: 921, name: 'App-Freigabe', version: 6, isDecoupled: true, activeTanMediaCount: 0, activeTanMedia: [], tanMediaRequirement: 0 },
  { id: 910, name: 'chipTAN manuell', version: 6, isDecoupled: false, activeTanMediaCount: 2, activeTanMedia: ['Karte 1', 'Karte 2'], tanMediaRequirement: 2 },
];
const ACCOUNTS = [
  { accountNumber: '1001', iban: 'DE02120300000000202051', accountType: 'CheckingAccount', currency: 'EUR', holder1: 'Erika Muster', product: 'Testgiro', customerId: 'erika' },
  { accountNumber: '1002', accountType: 'SecuritiesAccount', currency: 'EUR', holder1: 'Erika Muster', product: 'Testdepot', customerId: 'erika' },
  { accountNumber: '1003', accountType: 'CreditCardAccount', currency: 'EUR', holder1: 'Erika Muster', product: 'Testkarte', customerId: 'erika' },
  { accountNumber: '1004', accountType: 'CheckingAccount', currency: 'EUR', holder1: 'Erika Muster', product: 'Gesperrt', customerId: 'erika' },
];
const ok = { dialogId: '1', success: true, bankingInformationUpdated: false, bankAnswers: [], requiresTan: false };
const fail = (code, text) => ({ ...ok, success: false, bankAnswers: [{ code, text }] });
const day = (offset) => new Date(Date.now() - offset * 86_400_000);

export function client(real) {
  let method = METHODS.find((m) => m.id === real.tanMethodId);
  let media = real.tanMediaName;
  const info = real.bankingInformation;
  const pending = new Map();
  let asked = 0;
  let transfer;
  const challenge = () => ({ ...transfer.base, requiresTan: true, tanReference: 'ueb1', tanChallenge: method.isDecoupled ? 'Bitte gib die Überweisung in der Testbank-App frei.' : 'Gib die TAN für die Überweisung ein.' });
  const log = (name, extra) => state.calls.push({ ...extra, name });
  const gate = () => (real.pin === '12345' ? undefined : fail(9942, 'PIN falsch. Zugang nicht gesperrt.'));
  /** Verlangt einmal je Sitzung eine Freigabe und liefert danach das Ergebnis. */
  const withTan = (result, needed) => {
    if (!needed) return result;
    const ref = `ref${pending.size + 1}`;
    pending.set(ref, result);
    return { ...ok, requiresTan: true, tanReference: ref, tanChallenge: method.isDecoupled ? 'Bitte gib den Vorgang in der Testbank-App frei.' : 'Gib die TAN aus deinem Generator ein.' };
  };
  const proceed = (ref, tan) => {
    log('tan', { ref, tan });
    if (method.isDecoupled) return ++asked % 2 ? { ...ok, requiresTan: true, tanReference: ref } : pending.get(ref);
    return tan === '111111' ? pending.get(ref) : fail(9941, 'TAN falsch.');
  };
  const kind = (a) => a.accountType;
  return {
    config: { get availableTanMethods() { return info.bpd ? METHODS : []; }, get selectedTanMethod() { return method; }, get bankingInformation() { return info; } },
    selectTanMethod: (id) => (method = METHODS.find((m) => m.id === id)),
    selectTanMedia: (name) => { media = name; },
    canGetTanMedia: () => false,
    getTanMedia: async () => ({ ...ok, tanMediaList: [] }),
    synchronize: async () => {
      log('synchronize', { url: real.bankingUrl, blz: real.bankId, user: real.userId, method: method?.id, media });
      state.logins++;
      const refused = gate();
      if (refused) return refused;
      info.bpd = { transfers: true, version: 1, bankId: real.bankId, countryCode: 280, url: real.bankingUrl, bankName: 'Testbank', supportedTanMethods: METHODS, availableTanMethodIds: METHODS.map((m) => m.id), allowedTransactions: [] };
      if (!method) return ok;
      return withTan({ ...ok, bankingInformation: Object.assign(info, { systemId: 'sys-1', upd: { version: 1, usage: 0, bankAccounts: ACCOUNTS } }) }, true);
    },
    synchronizeWithTan: async (ref, tan) => proceed(ref, tan),
    canGetAccountBalance: (a) => kind(a) === 'CheckingAccount',
    canGetAccountStatements: (a) => kind(a) === 'CheckingAccount',
    canGetPortfolio: (a) => kind(a) === 'SecuritiesAccount',
    canGetCreditCardStatements: (a) => kind(a) === 'CreditCardAccount',
    canTransfer: (a) => !!a && kind(a) === 'CheckingAccount' && !!a.iban && !!info.bpd?.transfers && !!method,
    transfer: async (a, t) => {
      log('transfer', { account: a.accountNumber, payee: t.name, iban: t.iban, amount: t.amount, purpose: t.purpose, endToEndId: t.endToEndId });
      const refused = gate();
      const base = { ...ok, requiresVopConfirmation: false, transferId: `t${state.calls.length}`, endToEndId: t.endToEndId, outcomeUncertain: false, retrySafe: false };
      if (refused) return { ...base, ...refused, failureReason: 'rejected', retrySafe: true };
      const vop = t.name === 'Max Mustermann' || t.name === 'Verloren' ? { result: 'match', noticeStructured: false, reasons: [] }
        : /Mustermann/.test(t.name) ? { result: 'closeMatch', suggestedName: 'Max Mustermann', notice: 'Hinweis der Testbank:<br>Bei Abweichungen haftet die Bank nicht.', noticeStructured: true, reasons: [] }
        : { result: 'noMatch', notice: 'Hinweis der Testbank: Bei Abweichungen haftet die Bank nicht.', noticeStructured: false, reasons: [] };
      transfer = { base: { ...base, vop }, order: { ...t, account: a.accountNumber }, asked: 0 };
      return vop.result === 'match' ? challenge() : { ...transfer.base, requiresVopConfirmation: true };
    },
    confirmTransfer: async (id) => {
      log('confirm', { id });
      return challenge();
    },
    transferWithTan: async (ref, tan) => {
      log('transferTan', { ref, tan });
      if (method.isDecoupled && ++transfer.asked < 2) return { ...challenge(), tanChallenge: undefined };
      if (!method.isDecoupled && tan !== '111111') return { ...transfer.base, success: false, bankAnswers: [{ code: 9941, text: 'TAN falsch.' }], failureReason: 'rejected', retrySafe: true };
      state.transfers.push(transfer.order);
      if (transfer.order.name === 'Verloren') return { ...transfer.base, success: false, failureReason: 'the answer to the order got lost', outcomeUncertain: true };
      return { ...transfer.base, bankAnswers: [{ code: 20, text: 'Auftrag ausgeführt.' }] };
    },
    cancelTransfer: async (id) => {
      log('cancel', { id });
      return { ...transfer.base, success: false, failureReason: 'cancelled', retrySafe: true };
    },
    getAccountBalance: async (a) => {
      log('balance', { account: a.accountNumber, url: real.bankingUrl });
      return gate() ?? (a.accountNumber === '1004' ? fail(9010, 'Konto für diesen Zugang nicht freigeschaltet.') : { ...ok, balance: { date: day(0), currency: 'EUR', balance: 1234.56, creditLimit: 500 } });
    },
    getAccountBalanceWithTan: async (ref, tan) => proceed(ref, tan),
    getAccountStatements: async (a, from) => {
      log('statements', { account: a.accountNumber, from });
      const transactions = [
        { entryDate: day(2), valueDate: day(2), amount: -42.5, remoteName: 'Bäckerei  Krume', purpose: 'Danke für\nIhren Einkauf', remoteAccountNumber: 'DE89370400440532013000', bookingText: 'Lastschrift', e2eReference: 'NOTPROVIDED' },
        { entryDate: day(2), valueDate: day(2), amount: -42.5, remoteName: 'Bäckerei  Krume', purpose: 'Danke für\nIhren Einkauf', remoteAccountNumber: 'DE89370400440532013000', bookingText: 'Lastschrift', e2eReference: 'NOTPROVIDED' },
        { entryDate: day(1), valueDate: day(1), amount: 2500, remoteName: 'Arbeitgeber GmbH', purpose: 'Gehalt', bookingText: 'Gutschrift' },
        ...state.transfers.filter((t) => t.account === a.accountNumber).map((t) => ({ entryDate: day(0), valueDate: day(0), amount: -t.amount, remoteName: t.name, purpose: t.purpose ?? '', remoteAccountNumber: t.iban, bookingText: 'Überweisung', e2eReference: t.endToEndId })),
      ].filter((t) => !from || t.entryDate >= from);
      // Wie bei echten Banken: Ältere Umsätze gibt es nur mit Freigabe.
      return gate() ?? withTan({ ...ok, statements: [{ transactions }] }, !from || from < day(90));
    },
    getAccountStatementsWithTan: async (ref, tan) => proceed(ref, tan),
    getPortfolio: async (a) => {
      log('portfolio', { account: a.accountNumber });
      return gate() ?? { ...ok, portfolioStatement: { totalValue: 3350.5, currency: 'EUR', holdings: [
        { isin: 'IE00B4L5Y983', name: 'Welt ETF', amount: 25, price: 100.02, value: 2500.5, currency: 'EUR', date: day(1), acquisitionPrice: 80 },
        { isin: 'DE0007164600', name: 'Software AG Beispiel', amount: 5, price: 170, value: 850, currency: 'EUR', date: day(1) },
      ] } };
    },
    getPortfolioWithTan: async (ref, tan) => proceed(ref, tan),
    getCreditCardStatements: async (a, from) => {
      log('card', { account: a.accountNumber, from });
      return gate() ?? { ...ok, balance: { date: day(0), currency: 'EUR', balance: -99.9 }, statements: [{ transactionDate: day(3), valueDate: day(2), amount: -99.9, currency: 'EUR', purpose: 'Hotel Beispiel', reference: 'k1' }] };
    },
    getCreditCardStatementsWithTan: async (ref, tan) => proceed(ref, tan),
  };
}
