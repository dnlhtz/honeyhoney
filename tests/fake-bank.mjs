import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { createServer } from 'node:http';

/**
 * Nachgestelltes Enable Banking nach der veröffentlichten Schnittstelle.
 * Prüft Unterschrift, Reihenfolge und Pflichtfelder, ersetzt aber keinen Test gegen den echten Dienst.
 */
export async function startFakeBank() {
  const applicationId = '11111111-2222-3333-4444-555555555555';
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const state = {
    transactions: [tx('2026-01-05', -12.34, 'Laden Eins', 'Einkauf', 'r1'), tx('2026-01-06', 2500.1, 'Firma Zwei', 'Lohn', 'r2'), tx('2026-01-07', -0.07, 'Drei', 'Centbetrag')],
    sessions: new Map(), valid: true, paymentStatus: 'ACCP', rateLimited: false, tooEarly: false, requests: [],
  };
  const pages = new Map();
  let next = 1;

  const signed = (header = '') => {
    const [head, body, signature] = header.replace('Bearer ', '').split('.');
    if (!signature || !verify('sha256', Buffer.from(`${head}.${body}`), createPublicKey(publicKey), Buffer.from(signature, 'base64url'))) return false;
    const claims = JSON.parse(Buffer.from(body, 'base64url'));
    return JSON.parse(Buffer.from(head, 'base64url')).kid === applicationId && claims.iss === 'enablebanking.com' && claims.aud === 'api.enablebanking.com' && claims.exp > Date.now() / 1000;
  };

  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const base = `http://127.0.0.1:${server.address().port}`;
    const url = new URL(req.url, base);
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const fail = (status, error, message = error) => reply(status, { code: status, error, message });
    if (!signed(req.headers.authorization)) return fail(401, 'UNAUTHORIZED');
    const body = raw ? JSON.parse(raw) : undefined;
    state.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    const route = `${req.method} ${url.pathname}`;
    const page = (kind, id) => {
      const address = `${base}/seite/${next++}`;
      pages.set(address, { kind, state: body.state, redirect: body.redirect_url, code: `code-${id}` });
      return address;
    };

    if (route === 'GET /aspsps') {
      return reply(200, { aspsps: url.searchParams.get('country') === 'DE' ? [
        { name: 'Testbank', country: 'DE', psu_types: ['personal', 'business'], maximum_consent_validity: 90 * 86400, payments: [{ payment_type: 'SEPA' }] },
        { name: 'Nur Firmen AG', country: 'DE', psu_types: ['business'], maximum_consent_validity: 90 * 86400, payments: [] },
      ] : [] });
    }
    if (route === 'POST /auth') {
      const until = Date.parse(body.access?.valid_until);
      if (!body.aspsp?.name || !body.state || !body.redirect_url || !body.psu_type || !(until > Date.now()) || until > Date.now() + 90 * 86400_000) return fail(422, 'WRONG_REQUEST_PARAMETERS');
      return reply(200, { url: page('konto', next), authorization_id: 'a' });
    }
    if (route === 'POST /sessions') {
      if (!body.code?.startsWith('code-')) return fail(422, 'WRONG_AUTHORIZATION_CODE');
      const id = `s${next++}`;
      const uid = `uid-${id}`;
      state.sessions.set(id, uid);
      state.valid = true;
      return reply(200, { session_id: id, accounts: [{ uid, identification_hash: 'hash1', account_id: { iban: 'DE89370400440532013000' }, details: 'Testkonto', name: 'A. Beispiel', cash_account_type: 'CACC', currency: 'EUR' }], access: { valid_until: new Date(Date.now() + 86400_000).toISOString() } });
    }
    if (req.method === 'DELETE' && url.pathname.startsWith('/sessions/')) {
      return state.sessions.delete(url.pathname.split('/').pop()) ? reply(200, { message: 'OK' }) : fail(404, 'SESSION_DOES_NOT_EXIST');
    }
    if (url.pathname.startsWith('/accounts/')) {
      const [, , uid, what] = url.pathname.split('/');
      if (![...state.sessions.values()].includes(uid) || !state.valid) return fail(401, 'EXPIRED_SESSION');
      if (state.rateLimited) return fail(429, 'ASPSP_RATE_LIMIT_EXCEEDED');
      if (what === 'balances') return reply(200, { balances: [{ balance_type: 'CLAV', balance_amount: { currency: 'EUR', amount: '9999.00' } }, { balance_type: 'CLBD', balance_amount: { currency: 'EUR', amount: '1234.56' } }] });
      if (state.tooEarly && url.searchParams.get('strategy') !== 'longest') return fail(422, 'WRONG_TRANSACTIONS_PERIOD');
      const from = url.searchParams.get('date_from') ?? '';
      const list = state.transactions.filter((t) => t.booking_date >= from);
      const at = Number(url.searchParams.get('continuation_key') ?? 0);
      // Die erste Seite ist leer und hat trotzdem eine Fortsetzung, wie es die Anleitung ankündigt.
      return reply(200, { transactions: at === 0 ? [] : list.slice((at - 1) * 2, at * 2), continuation_key: at * 2 < list.length ? String(at + 1) : null });
    }
    if (route === 'POST /payments') {
      const order = body.payment_request?.credit_transfer_transaction?.[0];
      if (!order?.instructed_amount?.amount || !order.beneficiary?.creditor_account?.identification || !body.payment_request.debtor_account || !body.payment_type || !body.redirect_url) return fail(422, 'WRONG_REQUEST_PARAMETERS');
      return reply(200, { payment_id: 'pay-1', status: 'RCVD', url: page('zahlung', next) });
    }
    if (route === 'GET /payments/pay-1') return reply(200, { payment_id: 'pay-1', status: state.paymentStatus, status_reason_information: state.paymentStatus === 'RJCT' ? { status_reason_description: 'Limit überschritten' } : null });
    return fail(404, 'NOT_FOUND', route);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const approve = (address, query) => {
    const p = pages.get(address);
    return `${p.redirect}?${new URLSearchParams(query ?? { state: p.state, ...(p.kind === 'konto' ? { code: p.code } : {}) })}`;
  };
  return { url: `http://127.0.0.1:${server.address().port}`, applicationId, privateKey, state, approve, lastPage: () => [...pages.keys()].at(-1), close: () => server.close() };
}

export function tx(date, amount, name, purpose, ref) {
  const out = amount < 0;
  return {
    entry_reference: ref ?? null, transaction_id: null, transaction_amount: { currency: 'EUR', amount: Math.abs(amount).toFixed(2) }, credit_debit_indicator: out ? 'DBIT' : 'CRDT',
    status: 'BOOK', booking_date: date, value_date: date, remittance_information: [purpose], [out ? 'creditor' : 'debtor']: { name },
  };
}
