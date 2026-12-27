/**
 * Datos inventados de los doce gráficos. Salen de un generador con semilla: cada corrida dibuja
 * exactamente lo mismo en cada candidata. No hay textos aquí: los nombres de series y categorías
 * son índices que la interfaz traduce.
 */

/** Generador pseudoaleatorio mulberry32: pequeño y con la misma salida en cualquier motor. */
export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SeriesRow {
  period: number;
  series: number;
  value: number;
}

export interface ItemRow {
  item: number;
  value: number;
}

export interface ComboRow {
  period: number;
  volume: number;
  rate: number;
}

export interface PointRow {
  x: number;
  y: number;
  series: number;
}

export interface CellRow {
  day: number;
  hour: number;
  value: number;
}

export interface SampleRow {
  /** Milisegundos desde la época. El eje se rotula en UTC. */
  time: number;
  value: number;
}

const round = (value: number, decimals = 1) => Number(value.toFixed(decimals));

/** `series` caminatas de `periods` pasos, una fila por serie y periodo. */
function walks(seed: number, series: number, periods: number, base: number): SeriesRow[] {
  const random = seeded(seed);
  const rows: SeriesRow[] = [];
  for (let s = 0; s < series; s++) {
    let value = base * (1 - s * 0.18);
    for (let p = 1; p <= periods; p++) {
      value = Math.max(base * 0.15, value + (random() - 0.42) * base * 0.12);
      rows.push({ period: p, series: s, value: round(value) });
    }
  }
  return rows;
}

function groups(seed: number, series: number, items: number): SeriesRow[] {
  const random = seeded(seed);
  const rows: SeriesRow[] = [];
  for (let s = 0; s < series; s++) {
    for (let p = 1; p <= items; p++) {
      rows.push({ period: p, series: s, value: round(30 + random() * 70) });
    }
  }
  return rows;
}

function ranking(seed: number, items: number): ItemRow[] {
  const random = seeded(seed);
  return Array.from({ length: items }, (_, item) => ({
    item,
    value: round(200 + random() * 800, 0),
  })).sort((a, b) => b.value - a.value);
}

function combo(seed: number, periods: number): ComboRow[] {
  const random = seeded(seed);
  return Array.from({ length: periods }, (_, i) => ({
    period: i + 1,
    volume: round(400 + i * 25 + random() * 180, 0),
    rate: round(2 + random() * 3 + i * 0.12, 2),
  }));
}

function donut(seed: number, slices: number): ItemRow[] {
  const random = seeded(seed);
  return Array.from({ length: slices }, (_, item) => ({
    item,
    value: round((slices - item) * 12 + random() * 10, 0),
  }));
}

function scatter(seed: number, points: number): PointRow[] {
  const random = seeded(seed);
  /** Normal estándar (Box-Muller). */
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const centers = [
    { x: 30, y: 40 },
    { x: 55, y: 70 },
    { x: 75, y: 35 },
  ];
  return Array.from({ length: points }, (_, i) => {
    const series = i % centers.length;
    const center = centers[series] ?? { x: 0, y: 0 };
    return { x: round(center.x + normal() * 9, 2), y: round(center.y + normal() * 9, 2), series };
  });
}

function heatmap(seed: number): CellRow[] {
  const random = seeded(seed);
  const rows: CellRow[] = [];
  for (let day = 0; day < 7; day++) {
    for (let hour = 0; hour < 24; hour++) {
      const shape = Math.exp(-((hour - 13) ** 2) / 30) * (day < 5 ? 1 : 0.45);
      rows.push({ day, hour, value: Math.round(shape * 90 + random() * 14) });
    }
  }
  return rows;
}

function funnel(seed: number, stages: number): ItemRow[] {
  const random = seeded(seed);
  let value = 12000;
  return Array.from({ length: stages }, (_, item) => {
    const row = { item, value: Math.round(value) };
    value *= 0.45 + random() * 0.25;
    return row;
  });
}

/** Un valor por minuto a partir de un instante fijo. */
export function longSeries(seed: number, points: number): SampleRow[] {
  const random = seeded(seed);
  const start = Date.UTC(2025, 0, 1);
  let value = 500;
  return Array.from({ length: points }, (_, i) => {
    value += (random() - 0.5) * 6 + Math.sin(i / 900) * 0.12;
    return { time: start + i * 60_000, value: round(value, 2) };
  });
}

export const LONG_SERIES_POINTS = 50_000;
export const SCATTER_POINTS = 5_000;

export function datasets() {
  return {
    line: walks(11, 2, 24, 120),
    area: walks(23, 4, 24, 90),
    grouped: groups(31, 3, 6),
    ranking: ranking(41, 10),
    combo: combo(53, 12),
    donut: donut(61, 5),
    scatter: scatter(71, SCATTER_POINTS),
    heatmap: heatmap(83),
    funnel: funnel(97, 5),
    sparkline: walks(101, 1, 30, 200),
    long: longSeries(113, LONG_SERIES_POINTS),
    dark: walks(127, 4, 18, 150),
  };
}

export type Datasets = ReturnType<typeof datasets>;
