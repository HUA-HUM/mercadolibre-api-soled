import { ToolInputError } from 'src/app/controllers/mcp/tools/toolKit';

/** The store's timezone: Argentina, no daylight saving. */
const OFFSET = '-03:00';
const DAY_MS = 24 * 60 * 60 * 1000;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface Period {
  from: string;
  to: string;
}

/** Today in Argentina, as YYYY-MM-DD. */
export function todayAr(now = new Date()): string {
  return new Date(now.getTime() - 3 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/** Inclusive period; defaults to the last `days` days ending today. */
export function resolvePeriod(
  from: string | undefined,
  to: string | undefined,
  days: number,
  maxDays: number,
  now = new Date(),
): Period {
  const end = to ?? todayAr(now);
  const start = from ?? addDays(end, -(days - 1));
  for (const value of [start, end]) {
    if (!DATE.test(value) || Number.isNaN(Date.parse(value))) {
      throw new ToolInputError(`"${value}" no es una fecha AAAA-MM-DD.`);
    }
  }
  if (start > end)
    throw new ToolInputError('La fecha desde es posterior a la fecha hasta.');
  const span = (Date.parse(end) - Date.parse(start)) / DAY_MS + 1;
  if (span > maxDays) {
    throw new ToolInputError(
      `El período puede tener hasta ${maxDays} días; este tiene ${span}.`,
    );
  }
  return { from: start, to: end };
}

/** Bounds for ML's order.date_created filters. */
export function orderDateRange(period: Period) {
  return {
    'order.date_created.from': `${period.from}T00:00:00.000${OFFSET}`,
    'order.date_created.to': `${period.to}T23:59:59.999${OFFSET}`,
  };
}

/** The Argentina calendar day of an ML timestamp. */
export function dayOf(timestamp: string): string {
  return new Date(Date.parse(timestamp) - 3 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
}

export function bucketOf(
  day: string,
  groupBy: 'day' | 'week' | 'month',
): string {
  if (groupBy === 'day') return day;
  if (groupBy === 'month') return day.slice(0, 7);
  // ISO-like week, starting Monday.
  const date = new Date(`${day}T12:00:00Z`);
  const monday = addDays(day, -((date.getUTCDay() + 6) % 7));
  return `semana del ${monday}`;
}
