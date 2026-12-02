import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Columns2, MessageSquarePlus, Play } from "lucide-react";
import type { Polarization, SpectrumData, SpectrumRow } from "@/lib/kosmoxSpectrum";
import css from "./SpectrumView.module.css";

export interface SpectrumProps {
  mode: "chart" | "table";
  data: SpectrumData;
  harmonic: number | null;
  polarization: Polarization;
  onSelect: (harmonic: number) => void;
  onPolarization: (polarization: Polarization) => void;
  onCompare: () => void;
  onDiscuss?: () => void;
  onRun?: () => void;
  busy?: boolean;
}

const columns = ["harmonic", "frequency", "upper", "lower", "directionality"] as const;
const readings = ["frequency", "upper", "lower", "directionality"] as const;
const sides = ["upper", "lower"] as const;
type Column = (typeof columns)[number];
const columnLabels = {
  harmonic: "order", frequency: "frequency", upper: "upper", lower: "lower", directionality: "directionality",
} as const;

function forChannel(row: SpectrumRow, pol: Polarization) {
  return {
    harmonic: row.harmonic,
    frequency: row.frequency,
    upper: pol === "all" ? row.upper : row[`upper_${pol}`],
    lower: pol === "all" ? row.lower : row[`lower_${pol}`],
    directionality: pol === "all" ? row.directionality : row[`directionality_${pol}`],
  };
}
type ChannelRow = ReturnType<typeof forChannel>;

function numberText(value: number) {
  if (value === 0) return "0";
  if (Math.abs(value) < 1e-3 || Math.abs(value) >= 1e4) return value.toExponential(5);
  return Number(value.toPrecision(7)).toString();
}
function orderText(m: number) {
  return m > 0 ? `+${m}` : String(m);
}

type SelectRowsProps = Pick<SpectrumProps, "harmonic" | "onSelect"> & { rows: ChannelRow[] };

function SpectrumTable({ rows, harmonic, onSelect }: SelectRowsProps) {
  const { t } = useTranslation("session");
  const [sort, setSort] = useState<{ column: Column; descending: boolean }>({ column: "harmonic", descending: false });
  const sorted = [...rows].sort((a, b) => {
    const av = a[sort.column];
    const bv = b[sort.column];
    if (av === null) return bv === null ? a.harmonic - b.harmonic : 1;
    if (bv === null) return -1;
    return (sort.descending ? bv - av : av - bv) || a.harmonic - b.harmonic;
  });
  return <div className={css.tableWrap}>
    <table className={css.table} aria-label={t("spectrum.table")}>
      <thead><tr>{columns.map(key =>
        <th key={key} scope="col" aria-sort={sort.column === key ? (sort.descending ? "descending" : "ascending") : undefined}>
          <button type="button" onClick={() => setSort({ column: key, descending: sort.column === key && !sort.descending })}>
            {t(`spectrum.${columnLabels[key]}`)}
            {sort.column === key && (sort.descending ? <ArrowDown size={12}/> : <ArrowUp size={12}/>)}
          </button>
        </th>)}</tr></thead>
      <tbody>{sorted.map(row => <tr key={row.harmonic} data-selected={row.harmonic === harmonic}
        onClick={() => onSelect(row.harmonic)}>
        <th scope="row"><button type="button" aria-pressed={row.harmonic === harmonic}
          aria-label={t("spectrum.harmonicReadout", { order: orderText(row.harmonic) })}>
          {orderText(row.harmonic)}</button></th>
        <td>{numberText(row.frequency)}</td><td>{numberText(row.upper)}</td><td>{numberText(row.lower)}</td>
        <td>{row.directionality === null ? t("spectrum.undefined") : numberText(row.directionality)}</td>
      </tr>)}</tbody>
    </table>
  </div>;
}

function SpectrumChart({ rows, harmonic, onSelect }: SelectRowsProps) {
  const { t } = useTranslation("session");
  const [log, setLog] = useState(true);
  const positive = rows.flatMap(row => [row.upper, row.lower]).filter(value => value > 0);
  const logAxis = log && positive.length > 0;
  const maxPower = positive.length ? Math.max(...positive) : 1;
  const top = logAxis ? Math.ceil(Math.log10(maxPower)) : maxPower;
  const bottom = logAxis ? Math.min(top - 1, Math.floor(Math.log10(Math.min(...positive)))) : 0;
  const first = rows[0].harmonic;
  const last = rows[rows.length - 1].harmonic;
  const x = (m: number) => first === last ? 210 : 66 + 306 * (m - first) / (last - first);
  const y = (power: number) => 160 - 136 * ((logAxis ? Math.log10(power) : power) - bottom) / (top - bottom);
  const path = (side: "upper" | "lower") => {
    let penDown = false;
    return rows.map(row => {
      const power = row[side];
      if (logAxis && power <= 0) { penDown = false; return ""; }
      const point = `${penDown ? "L" : "M"}${x(row.harmonic)} ${y(power)}`;
      penDown = true;
      return point;
    }).join(" ");
  };
  const yTick = (tick: number) => logAxis ? `1e${tick}` : Number(tick.toPrecision(2)).toString();
  const ticks = logAxis
    ? Array.from({ length: Math.min(5, top - bottom + 1) }, (_, i) => Math.round(bottom + i * (top - bottom) / Math.min(4, top - bottom)))
    : [0, maxPower / 2, maxPower];
  return <div className={css.plot}>
    <div className={css.legend}>
      <span className={css.upper}>{t("spectrum.upper")}</span>
      <span className={css.lower}>{t("spectrum.lower")}</span>
      <label><input type="checkbox" checked={logAxis} disabled={!positive.length}
        onChange={e => setLog(e.target.checked)}/>{t("spectrum.logScale")}</label>
    </div>
    <svg viewBox="0 0 410 198" role="group" aria-label={t("spectrum.chart")}>
      {ticks.map(tick => {
        const at = 160 - 136 * (tick - bottom) / (top - bottom);
        return <g key={tick} className={css.axis}><line x1={60} x2={379} y1={at} y2={at}/>
          <text x={53} y={at + 4} textAnchor="end">{yTick(tick)}</text></g>;
      })}
      {sides.map(side => <g key={side} className={css[side]}>
        <path className={css.curve} d={path(side)} strokeDasharray={side === "lower" ? "5 3" : undefined}/>
        {rows.filter(row => !logAxis || row[side] > 0).map(row =>
          <circle key={row.harmonic} cx={x(row.harmonic)} cy={y(row[side])} r={2.8}/>)}
      </g>)}
      {rows.map((row, i) => {
        const center = x(row.harmonic);
        const left = i ? (x(rows[i - 1].harmonic) + center) / 2 : 60;
        const right = i < rows.length - 1 ? (x(rows[i + 1].harmonic) + center) / 2 : 379;
        return <g key={row.harmonic} className={css.pointTarget} tabIndex={0} role="button"
          aria-label={t("spectrum.harmonicReadout", { order: orderText(row.harmonic) })}
          aria-pressed={row.harmonic === harmonic} onClick={() => onSelect(row.harmonic)}
          onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(row.harmonic); } }}>
          <rect x={left} y={15} width={right - left} height={166} fill="transparent"/>
          <line x1={center} x2={center} y1={16} y2={164}/>
          <text x={center} y={178} textAnchor="middle">{orderText(row.harmonic)}</text>
        </g>;
      })}
      <text className={css.axisTitle} x={216} y={195} textAnchor="middle">{t("spectrum.order")}</text>
    </svg>
    {logAxis && rows.some(row => row.upper === 0 || row.lower === 0) && <small>{t("spectrum.logNote")}</small>}
  </div>;
}

export function SpectrumView({ mode, data, harmonic, polarization, onSelect, onPolarization, onCompare, onDiscuss, onRun, busy }: SpectrumProps) {
  const { t } = useTranslation("session");
  const polSelect = useId();
  const rows = data.rows.map(row => forChannel(row, polarization)).sort((a, b) => a.harmonic - b.harmonic);
  const selected = rows.find(row => row.harmonic === harmonic);
  return <section className={css.spectrum} aria-label={t(mode === "chart" ? "spectrum.chart" : "spectrum.table")}>
    <header className={css.header}>
      <div className={css.heading}><strong>{t("spectrum.title")}</strong>
        <code title={t("spectrum.revision") + " · " + data.revision}>{data.revision.slice(0, 10)}</code></div>
      <small>{t("spectrum.inspection")}</small>
    </header>
    <div className={css.toolbar}>
      <label htmlFor={polSelect}>{t("spectrum.polarization")}</label>
      <select id={polSelect} value={polarization} onChange={e => onPolarization(e.target.value as Polarization)}>
        <option value="all">{t("spectrum.all")}</option>
        {(["TE", "TM"] as const).map(p => <option key={p} value={p}>{p}</option>)}
      </select>
      <button type="button" className={css.compare} onClick={onCompare}><Columns2 size={14}/>
        {t(mode === "chart" ? "spectrum.openTable" : "spectrum.openChart")}</button>
    </div>
    <p className={css.unit}>{t("spectrum.power")}</p>
    {rows.length === 0 ? <p role="status">{t("spectrum.missing")}</p> : mode === "chart"
      ? <SpectrumChart rows={rows} harmonic={harmonic} onSelect={onSelect}/>
      : <SpectrumTable rows={rows} harmonic={harmonic} onSelect={onSelect}/>}
    <div className={css.inspector} aria-live="polite">
      <strong>{selected ? t("spectrum.harmonicReadout", { order: orderText(selected.harmonic) }) : t("spectrum.pick")}</strong>
      {selected && <dl>{readings.map(key =>
        <div key={key}><dt>{t(`spectrum.${columnLabels[key]}`)}</dt>
          <dd>{selected[key] === null ? t("spectrum.undefined") : numberText(selected[key])}</dd></div>)}</dl>}
    </div>
    {(onDiscuss || onRun) && <footer className={css.actions}>
      {onDiscuss && <button type="button" onClick={onDiscuss} disabled={!selected}><MessageSquarePlus size={14}/>{t("spectrum.addToDraft")}</button>}
      {onRun && <button type="button" onClick={onRun} disabled={!selected || busy}><Play size={14}/>{t(busy ? "spectrum.running" : "spectrum.run")}</button>}
    </footer>}
  </section>;
}
