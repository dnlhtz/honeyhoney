import { useMemo, useState } from 'react';
import { MONTHS, formatDate, formatMoney } from '../core/format.ts';

const W = 860;
const H = 220;
const LEFT = 64;

function ticks(min: number, max: number): number[] {
  const span = Math.max(max - min, 100);
  const raw = span / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((f) => f * power).find((s) => s >= raw)!;
  const out: number[] = [];
  // Mindestens zwei Linien, sonst hat die Achse keine Höhe.
  for (let v = Math.floor(min / step) * step; v < max + step || out.length < 2; v += step) out.push(Math.round(v));
  return out;
}

const short = (cents: number): string => new Intl.NumberFormat('de-DE', { maximumFractionDigits: 0 }).format(cents / 100);

function Axis({ values, y }: { values: number[]; y(v: number): number }) {
  return <>{values.map((v) => <g key={v} className="axis"><line x1={LEFT} x2={W} y1={y(v)} y2={y(v)} /><text x={LEFT - 10} y={y(v) + 4} textAnchor="end">{short(v)}</text></g>)}</>;
}

/** Einnahmen und Ausgaben je Monat, nebeneinander. */
export function FlowChart({ rows }: { rows: { month: string; income: number; spending: number }[] }) {
  const [hover, setHover] = useState<number>();
  const values = ticks(0, Math.max(...rows.flatMap((r) => [r.income, r.spending]), 100));
  const top = values.at(-1)!;
  const y = (v: number) => 10 + (H - 10) * (1 - v / top);
  const band = (W - LEFT) / rows.length;
  const bar = Math.min(20, band / 2 - 3);
  // Oben gerundet, an der Grundlinie eckig.
  const column = (x: number, v: number) => {
    const h = H - y(v);
    const r = Math.min(4, h);
    return `M${x} ${H}v${-(h - r)}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}v${h - r}Z`;
  };
  const row = hover === undefined ? undefined : rows[hover];
  const label = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
  return (
    <figure className="chart">
      <figcaption>
        <span className="legend"><i className="income" /> Einnahmen</span><span className="legend"><i className="spending" /> Ausgaben</span>
        <span className="readout">{row && `${label(row.month)}: ${formatMoney(row.income)} rein, ${formatMoney(row.spending)} raus`}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H + 24}`} role="img" aria-label="Einnahmen und Ausgaben je Monat" onMouseLeave={() => setHover(undefined)}>
        <Axis values={values} y={y} />
        {rows.map((r, i) => {
          const center = LEFT + band * (i + 0.5);
          return (
            <g key={r.month} onMouseEnter={() => setHover(i)}>
              <rect className={`band${hover === i ? ' on' : ''}`} x={LEFT + band * i} y="0" width={band} height={H} />
              {r.income > 0 && <path className="income" d={column(center - bar - 1, r.income)} />}
              {r.spending > 0 && <path className="spending" d={column(center + 1, r.spending)} />}
              <text className="tick-label" x={center} y={H + 18} textAnchor="middle">{MONTHS[Number(r.month.slice(5)) - 1]!.slice(0, 3)}</text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export function BalanceChart({ points, label = 'Verlauf des Gesamtsaldos' }: { points: { date: string; balance: number }[]; label?: string }) {
  const [hover, setHover] = useState<number>();
  const { values, x, y, line } = useMemo(() => {
    const all = points.map((p) => p.balance);
    const v = ticks(Math.min(...all), Math.max(...all));
    const lo = v[0]!;
    const hi = v.at(-1)!;
    const px = (i: number) => LEFT + ((W - LEFT - 8) * i) / Math.max(1, points.length - 1);
    const py = (b: number) => 10 + (H - 10) * (1 - (b - lo) / (hi - lo));
    // Ein Saldo springt am Buchungstag, dazwischen bleibt er gleich: darum Stufen.
    return { values: v, x: px, y: py, line: points.map((p, i) => (i ? `H${px(i)}V${py(p.balance)}` : `M${px(0)} ${py(p.balance)}`)).join('') };
  }, [points]);
  const index = hover ?? points.length - 1;
  const point = points[index];
  if (!point) return null;
  return (
    <figure className="chart">
      <figcaption><span className="readout">{formatDate(point.date)}: {formatMoney(point.balance)}</span></figcaption>
      <svg
        viewBox={`0 0 ${W} ${H + 24}`} role="img" aria-label={label} onMouseLeave={() => setHover(undefined)}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const at = (((e.clientX - box.left) / box.width) * W - LEFT) / (W - LEFT - 8);
          setHover(Math.max(0, Math.min(points.length - 1, Math.round(at * (points.length - 1)))));
        }}
      >
        <Axis values={values} y={y} />
        <path className="line" d={line} />
        {hover !== undefined && <line className="cross" x1={x(index)} x2={x(index)} y1="0" y2={H} />}
        <circle className="dot" cx={x(index)} cy={y(point.balance)} r="5" />
        <text className="tick-label" x={LEFT} y={H + 18}>{formatDate(points[0]!.date)}</text>
        <text className="tick-label" x={W - 8} y={H + 18} textAnchor="end">{formatDate(points.at(-1)!.date)}</text>
      </svg>
    </figure>
  );
}

/** Erträge je Monat: erhaltene kräftig, erwartete blass darüber. */
export function IncomeChart({ rows }: { rows: { month: string; received: number; expected: number }[] }) {
  const [hover, setHover] = useState<number>();
  const values = ticks(0, Math.max(...rows.map((r) => r.received + r.expected), 100));
  const top = values.at(-1)!;
  const height = (v: number) => ((H - 10) * v) / top;
  const band = (W - LEFT) / rows.length;
  const bar = Math.min(22, band - 8);
  // Nur das obere Ende ist gerundet.
  const column = (x: number, base: number, h: number, round: boolean) => {
    const r = round ? Math.min(4, h) : 0;
    return `M${x} ${base}v${-(h - r)}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}v${h - r}Z`;
  };
  const row = hover === undefined ? undefined : rows[hover];
  return (
    <figure className="chart">
      <figcaption>
        <span className="legend"><i className="income" /> Erhalten</span><span className="legend"><i className="income expected" /> Erwartet</span>
        <span className="readout">{row && `${MONTHS[Number(row.month.slice(5)) - 1]} ${row.month.slice(0, 4)}: ${[row.received && `${formatMoney(row.received)} erhalten`, row.expected && `${formatMoney(row.expected)} erwartet`].filter(Boolean).join(', ') || 'nichts'}`}</span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H + 24}`} role="img" aria-label="Dividenden und Zinsen je Monat" onMouseLeave={() => setHover(undefined)}>
        <Axis values={values} y={(v) => H - height(v)} />
        {rows.map((r, i) => {
          const x = LEFT + band * (i + 0.5) - bar / 2;
          const got = height(r.received);
          const gap = r.received && r.expected ? 2 : 0;
          return (
            <g key={r.month} onMouseEnter={() => setHover(i)}>
              <rect className={`band${hover === i ? ' on' : ''}`} x={LEFT + band * i} y="0" width={band} height={H} />
              {r.received > 0 && <path className="income" d={column(x, H, got, !r.expected)} />}
              {r.expected > 0 && <path className="income expected" d={column(x, H - got - gap, height(r.expected), true)} />}
              <text className="tick-label" x={LEFT + band * (i + 0.5)} y={H + 18} textAnchor="middle">{r.month.endsWith('-01') ? `Jan ${r.month.slice(2, 4)}` : MONTHS[Number(r.month.slice(5)) - 1]!.slice(0, 3)}</text>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}
