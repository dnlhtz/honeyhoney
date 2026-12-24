import { createServer } from 'node:http';

/**
 * Nachgestellter finAPI-Server nach den veröffentlichten Schnittstellen von Access v2 und Web Form 2.0.
 * Er prüft Anmeldung und Pflichtfelder, ersetzt aber keinen Test gegen die echte Sandbox.
 */
export async function startFakeFinapi() {
  const state = { users: [], connections: [], transactions: [], forms: new Map(), requests: [], formResult: 'COMPLETED', taskResult: 'COMPLETED', paymentStatus: 'PENDING', rejectNextUserToken: false, pageSize: 2 };
  const seed = () => {
    state.connections.push({ id: 11, updateStatus: 'READY', bank: { name: 'finAPI Test Bank' } });
    state.transactions.push(
      tx(1, '2026-01-05', -12.34, 'Laden Eins', 'Einkauf'), tx(2, '2026-01-06', 2500.1, 'Firma Zwei', 'Lohn'), tx(3, '2026-01-07', -0.07, 'Drei', 'Centbetrag'),
    );
  };
  let nextForm = 1;
  const newForm = (url, kind) => {
    const form = { id: `form-${nextForm++}`, kind };
    form.url = `${url}/wf/${form.id}`;
    state.forms.set(form.id, form);
    return { id: form.id, url: form.url, status: 'NOT_YET_OPENED', payload: {} };
  };

  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const base = `http://127.0.0.1:${server.address().port}`;
    const url = new URL(req.url, base);
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body === undefined ? undefined : JSON.stringify(body)); };
    const fail = (status, message) => reply(status, { errors: [{ message, code: 'X', type: 'BUSINESS' }] });

    if (url.pathname === '/api/v2/oauth/token') {
      const form = new URLSearchParams(raw);
      if (form.get('client_id') !== 'test-client' || form.get('client_secret') !== 'test-secret') return fail(401, 'Bad client');
      if (form.get('grant_type') === 'client_credentials') return reply(200, { access_token: 'client-token', token_type: 'bearer', expires_in: 3600 });
      const user = state.users.find((u) => u.id === form.get('username') && u.password === form.get('password'));
      return user ? reply(200, { access_token: 'user-token', token_type: 'bearer', expires_in: 3600 }) : fail(400, 'Bad user');
    }
    const body = raw ? JSON.parse(raw) : undefined;
    state.requests.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), body });
    if (req.method === 'POST' && url.pathname === '/api/v2/users') {
      if (req.headers.authorization !== 'Bearer client-token') return fail(401, 'client token needed');
      state.users.push(body);
      return reply(201, body);
    }
    if (req.headers.authorization !== 'Bearer user-token' || state.rejectNextUserToken) {
      state.rejectNextUserToken = false;
      return fail(401, 'user token needed');
    }
    const route = `${req.method} ${url.pathname}`;
    if (route === 'POST /api/webForms/bankConnectionImport') return reply(201, newForm(base, 'import'));
    if (route === 'POST /api/webForms/paymentWithAccountId') return body.sender?.accountId && body.orders?.length ? reply(201, newForm(base, 'payment')) : fail(400, 'missing fields');
    if (route === 'POST /api/webForms/standingOrder') return body.sender?.accountId && body.startDate && body.frequency && body.recipient ? reply(201, newForm(base, 'standing')) : fail(400, 'missing fields');
    if (route === 'POST /api/webForms/directDebitWithAccountId') return body.receiver?.accountId && body.executionDate && body.orders.every((o) => o.mandateId && o.creditorId && o.payer) ? reply(201, newForm(base, 'debit')) : fail(400, 'missing fields');
    if (url.pathname.startsWith('/api/webForms/')) {
      const form = state.forms.get(url.pathname.split('/').pop());
      if (!form) return fail(404, 'no such form');
      if (state.formResult === 'COMPLETED' && form.kind === 'import' && !state.connections.length) seed();
      const payload = state.formResult === 'COMPLETED_WITH_ERROR' ? { errorCode: 'BANK_SERVER_REJECTION', errorMessage: 'Konto gesperrt' }
        : form.kind === 'import' ? { bankConnectionId: 11 } : form.kind === 'standing' ? { standingOrderId: 77 } : { paymentId: 55 };
      return reply(200, { ...form, status: state.formResult, payload });
    }
    if (route === 'POST /api/tasks/backgroundUpdate') return reply(201, { id: 'task-1', status: 'NOT_YET_STARTED', payload: { bankConnectionId: body.bankConnectionId } });
    if (route === 'GET /api/tasks/task-1') {
      const webForm = state.taskResult === 'WEB_FORM_REQUIRED' ? newForm(base, 'import') : null;
      return reply(200, { id: 'task-1', status: state.taskResult, payload: { bankConnectionId: 11, webForm, errorMessage: state.taskResult === 'COMPLETED_WITH_ERROR' ? 'Bank nicht erreichbar' : null } });
    }
    if (route === 'GET /api/v2/bankConnections') return reply(200, { connections: state.connections });
    if (route === 'DELETE /api/v2/bankConnections/11') { state.connections = []; return reply(200, {}); }
    if (route === 'GET /api/v2/accounts') {
      return reply(200, { accounts: state.connections.length ? [
        { id: 101, bankConnectionId: 11, accountName: 'Testkonto', iban: 'DE89370400440532013000', accountNumber: '532013000', accountCurrency: 'EUR', accountType: 'Checking', balance: 1234.56, interfaces: [] },
        { id: 102, bankConnectionId: 11, accountNumber: '9001', accountCurrency: 'EUR', accountType: 'Security', balance: 500, interfaces: [] },
      ] : [] });
    }
    if (route === 'GET /api/v2/transactions') {
      const page = Number(url.searchParams.get('page'));
      return reply(200, { transactions: state.transactions.slice((page - 1) * state.pageSize, page * state.pageSize), paging: { page, perPage: state.pageSize, pageCount: Math.max(1, Math.ceil(state.transactions.length / state.pageSize)), totalCount: state.transactions.length }, income: 0, spending: 0, balance: 0 });
    }
    if (route === 'GET /api/v2/securities') return reply(200, { securities: [{ id: 5, accountId: 102, name: 'Beispielfonds', isin: 'DE0000000001', quantityNominal: 10, quote: 50, quoteCurrency: 'EUR', marketValue: 500, entryQuote: 40, profitOrLoss: 100 }], paging: { page: 1, perPage: 500, pageCount: 1, totalCount: 1 } });
    if (route === 'GET /api/v2/payments') return reply(200, { payments: [{ id: 55, status: state.paymentStatus, bankMessage: state.paymentStatus === 'NOT_SUCCESSFUL' ? 'Limit überschritten' : undefined }] });
    if (route === 'GET /api/v2/standingOrders') return reply(200, { standingOrders: [{ id: 77, status: 'SUCCESSFUL' }] });
    return fail(404, `unknown ${route}`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => server.close() };
}

export const tx = (id, date, amount, counterpartName, purpose) => ({ id, accountId: 101, valueDate: date, bankBookingDate: date, finapiBookingDate: date, amount, currency: 'EUR', purpose, counterpartName, labels: [] });
