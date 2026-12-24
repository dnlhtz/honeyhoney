import type { Account } from '../core/types.ts';
import { formatDate, formatMoney } from '../core/format.ts';
import { useStore } from './state.tsx';
import { Empty, Money } from './parts.tsx';

const number = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat('de-DE', { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' });

export function Holdings({ account, onEdit }: { account: Account; onEdit(): void }) {
  const { data } = useStore();
  const rows = data.holdings.filter((h) => h.accountId === account.id).sort((a, b) => b.value - a.value);
  const total = rows.reduce((s, h) => s + h.value, 0);
  const profit = rows.reduce((s, h) => s + (h.profit ?? 0), 0);
  return (
    <div className="view">
      <header className="head">
        <div><h1>{account.name}</h1><button className="link" onClick={onEdit}>Konto bearbeiten</button></div>
        <strong className="balance"><Money cents={total} currency={account.currency} /></strong>
      </header>
      {!rows.length ? <Empty title="Keine Wertpapiere"><p>Die Bank hat für dieses Depot keinen Bestand geliefert.</p></Empty> : (
        <table>
          <thead><tr><th>Wertpapier</th><th className="num">Stück</th><th className="num">Kurs</th><th className="num">Wert</th><th className="num">Gewinn / Verlust</th></tr></thead>
          <tbody>
            {rows.map((h) => (
              <tr key={h.id}>
                <td><strong>{h.name}</strong><small>{[h.isin, h.wkn].filter(Boolean).join(', ')}</small></td>
                <td className="num">{number.format(h.quantity)}</td>
                <td className="num">{h.quote === undefined ? '' : `${number.format(h.quote)} ${h.quoteCurrency ?? ''}`}<small>{h.quoteDate && formatDate(h.quoteDate)}</small></td>
                <td className="num"><Money cents={h.value} currency={account.currency} /></td>
                <td className="num">{h.profit !== undefined && <><Money cents={h.profit} currency={account.currency} tone /><small>{h.value !== h.profit && percent.format(h.profit / (h.value - h.profit))}</small></>}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr><td colSpan={3}>Summe</td><td className="num">{formatMoney(total, account.currency)}</td><td className="num"><Money cents={profit} currency={account.currency} tone /></td></tr></tfoot>
        </table>
      )}
    </div>
  );
}
