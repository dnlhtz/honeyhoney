import { createServer } from 'node:http';

/** Nachgestelltes Yahoo Finance: Suche nach ISIN und Tageskurse. Ersetzt keinen Test gegen den echten Dienst. */
export async function startFakeQuotes() {
  const state = { search: {}, charts: {}, status: 200, requests: [] };
  const seconds = (day, hour = 16) => Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`) / 1000;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    state.requests.push({ path: decodeURIComponent(url.pathname), query: Object.fromEntries(url.searchParams), agent: req.headers['user-agent'] });
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (state.status !== 200) return reply(state.status, {});
    if (url.pathname === '/v1/finance/search') return reply(200, { quotes: state.search[url.searchParams.get('q')] ?? [] });
    const chart = state.charts[decodeURIComponent(url.pathname.split('/').pop())];
    if (!url.pathname.startsWith('/v8/finance/chart/') || !chart) return reply(404, { chart: { result: null, error: { code: 'Not Found' } } });
    const from = Number(url.searchParams.get('period1'));
    const points = chart.points.filter(([day]) => seconds(day) >= from);
    reply(200, { chart: { result: [{
      meta: { currency: chart.currency ?? 'EUR', gmtoffset: chart.gmtoffset ?? 3600, ...(chart.now ? { regularMarketPrice: chart.now[1], regularMarketTime: seconds(chart.now[0]) } : {}) },
      timestamp: points.map(([day]) => seconds(day)), indicators: { quote: [{ close: points.map(([, close]) => close) }] },
    }], error: null } });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, state, close: () => server.close() };
}
