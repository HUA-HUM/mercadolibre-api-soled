import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import type { MeliReadService } from '../MeliReadService';
import type { ReportProgress } from './McpReportsService';
import { round2 } from './orders';

// ML returns at most 100 billing rows per page and allows 5 calls a minute:
// go slowly and wait it out instead of failing the whole month.
const PAGE = 100;
const PAUSE_MS = 12_500;
const RATE_LIMIT_WAIT_MS = 15_000;
const RATE_LIMIT_RETRIES = 6;
/**
 * Billing pages are not stable: some come back short and the order shifts
 * between calls, so one pass repeats some rows and misses others. Rows are
 * kept by detail_id and the month is read again while rows are missing.
 */
const MAX_PASSES = 2;

/** Perceptions are taxes ML collects for the state: shown apart, never in the net. */
const PERCEPTION_CODES = new Set([
  'IIBB',
  'IIBBME',
  'IBTU',
  'IBCF',
  'IBCFME',
  'CGMV',
  'CBTUPP',
  'CIBT',
  'CSGRAL',
  'CIRE',
  'CIVA',
]);

export function isPerception(subType: string, detail: string): boolean {
  return PERCEPTION_CODES.has(subType) || /percep/i.test(detail);
}

// Sub types seen in Soled's billing. C… is a charge, B… its cancellation.
const CATEGORIES: [string, RegExp][] = [
  ['cuotas', /^[CB]VFN$/],
  ['comisiones', /^[CB]VF[A-Z]?$/],
  ['full', /^[CB]F(W|BA|CB)/],
  ['envios', /^([CB]XD|[CB]FF|[CB]SSTEC|CDE|CSE|CENV)/],
  ['devoluciones', /^[CB]DSD$/],
  ['publicidad', /^([CB]DLIT|PADS|CPADS)/],
];
const KEYWORDS: [string, RegExp][] = [
  ['cuotas', /cuotas/i],
  ['full', /full/i],
  ['devoluciones', /devoluci/i],
  ['envios', /env[ií]o|flex|colecta/i],
  ['publicidad', /publicidad|product ads|display/i],
  ['comisiones', /vender|unidad vendida|comisi/i],
];

export interface ChargeRow {
  id: number;
  order_id: number | null;
  type: string;
  sub_type: string;
  detail: string;
  amount: number;
  date: string;
}

export interface ChargesReport {
  period_key: string;
  period: { from: string; to: string; status: string } | null;
  /** What ML bills for the period, perceptions included. */
  ml_period_amount: number | null;
  rows_expected: number;
  rows_read: number;
  /** Perceptions plus net, to compare with ml_period_amount. */
  total_read: number;
  warning?: string;
  /** Charges minus bonuses, without perceptions. */
  net: number;
  charges: number;
  bonuses: number;
  by_category: Record<string, number>;
  by_sub_type: {
    sub_type: string;
    detail: string;
    amount: number;
    rows: number;
  }[];
  perceptions_total: number;
  perceptions: { sub_type: string; detail: string; amount: number }[];
  rows: ChargeRow[];
}

type BillingRow = {
  charge_info: {
    detail_id: number;
    creation_date_time: string;
    transaction_detail: string;
    detail_amount: number;
    detail_type: string;
    detail_sub_type: string;
  };
  sales_info?: { order_id?: number }[] | null;
};

export interface BillingPeriod {
  key: string;
  amount?: number;
  period: { date_from: string; date_to: string };
  period_status: string;
}

export function categoryOf(subType: string, detail: string): string {
  for (const [name, pattern] of CATEGORIES)
    if (pattern.test(subType)) return name;
  for (const [name, pattern] of KEYWORDS) if (pattern.test(detail)) return name;
  return 'sin_clasificar';
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** ML sometimes reports its rate limit as a 400 that mentions 429. */
export function isRateLimited(error: unknown): boolean {
  if (!(error instanceof MeliApiException)) return false;
  const body = error.getResponse() as { retryable?: boolean; message?: string };
  return (
    Boolean(body.retryable) || /\b429\b|rate limit/i.test(body.message ?? '')
  );
}

async function getPatiently<T>(read: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (!isRateLimited(error) || attempt >= RATE_LIMIT_RETRIES) throw error;
      await sleep(RATE_LIMIT_WAIT_MS);
    }
  }
}

const PERIODS_CACHE_MS = 10 * 60 * 1000;
let periodsCache: { at: number; periods: BillingPeriod[] } | null = null;

/**
 * The last 12 billing periods, newest first. ML allows 5 calls a minute
 * here and at most 12 per page, so the list is kept for a while.
 */
export async function billingPeriods(
  meli: MeliReadService,
): Promise<BillingPeriod[]> {
  if (periodsCache && Date.now() - periodsCache.at < PERIODS_CACHE_MS) {
    return periodsCache.periods;
  }
  const { results } = await getPatiently(() =>
    meli.get<{ results: BillingPeriod[] }>(
      '/billing/integration/monthly/periods',
      {
        group: 'ML',
        document_type: 'BILL',
        offset: 0,
        limit: 12,
      },
    ),
  );
  periodsCache = { at: Date.now(), periods: results };
  return results;
}

export function summarizeCharges(
  periodKey: string,
  period: BillingPeriod | null,
  rows: ChargeRow[],
  rowsExpected: number,
): ChargesReport {
  const bySub = new Map<
    string,
    { sub_type: string; detail: string; amount: number; rows: number }
  >();
  const perceptions = new Map<
    string,
    { sub_type: string; detail: string; amount: number }
  >();
  const byCategory: Record<string, number> = {};
  let charges = 0;
  let bonuses = 0;
  let perceptionsTotal = 0;

  for (const row of rows) {
    const signed = row.type === 'BONUS' ? -row.amount : row.amount;
    if (isPerception(row.sub_type, row.detail)) {
      const entry = perceptions.get(row.sub_type) ?? {
        sub_type: row.sub_type,
        detail: row.detail,
        amount: 0,
      };
      entry.amount = round2(entry.amount + signed);
      perceptions.set(row.sub_type, entry);
      perceptionsTotal += signed;
      continue;
    }
    if (row.type === 'BONUS') bonuses += row.amount;
    else charges += row.amount;
    const category = categoryOf(row.sub_type, row.detail);
    byCategory[category] = round2((byCategory[category] ?? 0) + signed);
    const entry = bySub.get(row.sub_type) ?? {
      sub_type: row.sub_type,
      detail: row.detail,
      amount: 0,
      rows: 0,
    };
    entry.amount = round2(entry.amount + signed);
    entry.rows += 1;
    bySub.set(row.sub_type, entry);
  }

  const net = round2(charges - bonuses);
  const totalRead = round2(net + perceptionsTotal);
  const mlAmount = period?.amount ?? null;
  const missing = rowsExpected - rows.length;
  let warning: string | undefined;
  if (missing > 0) {
    warning = `Mercado Libre no devolvió ${missing} de ${rowsExpected} movimientos aunque se leyó el período dos veces.`;
    if (mlAmount !== null) {
      warning += ` Lo leído suma ${totalRead}; Mercado Libre factura ${mlAmount} (diferencia ${round2(mlAmount - totalRead)}). Los totales por categoría pueden quedar cortos.`;
    }
  }

  return {
    period_key: periodKey,
    period: period
      ? {
          from: period.period.date_from,
          to: period.period.date_to,
          status: period.period_status,
        }
      : null,
    ml_period_amount: mlAmount,
    rows_expected: rowsExpected,
    rows_read: rows.length,
    total_read: totalRead,
    warning,
    net,
    charges: round2(charges),
    bonuses: round2(bonuses),
    by_category: byCategory,
    by_sub_type: [...bySub.values()].sort(
      (a, b) => Math.abs(b.amount) - Math.abs(a.amount),
    ),
    perceptions_total: round2(perceptionsTotal),
    perceptions: [...perceptions.values()].sort((a, b) => b.amount - a.amount),
    rows,
  };
}

export async function buildChargesReport(
  meli: MeliReadService,
  periodKey: string,
  progress: (p: ReportProgress) => Promise<void>,
): Promise<ChargesReport> {
  const period =
    (await billingPeriods(meli)).find((p) => p.key === periodKey) ?? null;
  const rows = new Map<number, ChargeRow>();
  let total = 0;

  for (let pass = 1; pass <= MAX_PASSES; pass++) {
    let offset = 0;
    do {
      const page = await getPatiently(() =>
        meli.get<{ total: number; results: BillingRow[] }>(
          `/billing/integration/periods/key/${periodKey}/group/ML/details`,
          { document_type: 'BILL', offset, limit: PAGE },
        ),
      );
      total = page.total;
      for (const result of page.results) {
        const info = result.charge_info;
        rows.set(info.detail_id, {
          id: info.detail_id,
          order_id: result.sales_info?.[0]?.order_id ?? null,
          type: info.detail_type,
          sub_type: info.detail_sub_type,
          detail: info.transaction_detail.trim(),
          amount: info.detail_amount,
          date: info.creation_date_time,
        });
      }
      // A short page still moves the offset only by what came back.
      offset += page.results.length || PAGE;
      await progress({
        step:
          pass === 1
            ? 'leyendo movimientos de facturación'
            : 'releyendo para completar movimientos faltantes',
        done: rows.size,
        total,
      });
      if (rows.size >= total) break;
      await sleep(PAUSE_MS);
    } while (offset < total);
    if (rows.size >= total) break;
  }

  return summarizeCharges(periodKey, period, [...rows.values()], total);
}
