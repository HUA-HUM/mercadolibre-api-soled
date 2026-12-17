import { ToolInputError } from 'src/app/controllers/mcp/tools/toolKit';

export const SKU_COSTS_HASH = 'sku-costs';
export const MAX_COST_ROWS = 2000;
const CURRENCIES = new Set(['ARS', 'USD']);

export interface SkuCost {
  unit_cost: number;
  currency_id: string;
  updated_at: string;
}

export interface CostRowInput {
  sku: string;
  unit_cost: number | string;
  currency_id?: string;
}

export interface ParsedCosts {
  rows: { sku: string; unit_cost: number; currency_id: string }[];
  errors: { line: number; reason: string }[];
  duplicates: string[];
}

/**
 * "1.234,56", "2.500", "1234.56" or 1234.56. A dot followed by groups of
 * exactly three digits is a thousands separator, as written in Argentina.
 */
export function parseAmount(value: number | string): number {
  if (typeof value === 'number') return value;
  const text = value.trim().replace(/\s|\$/g, '');
  if (/,\d{1,2}$/.test(text)) {
    return Number(text.replace(/\./g, '').replace(',', '.'));
  }
  if (/^\d{1,3}(\.\d{3})+$/.test(text)) return Number(text.replace(/\./g, ''));
  return Number(text.replace(/,/g, ''));
}

/** CSV with columns sku, unit_cost and optional currency_id; separator "," or ";". */
export function csvToRows(csv: string): CostRowInput[] {
  const lines = csv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  const separator = lines[0].includes(';') ? ';' : ',';
  const header = lines[0].split(separator).map((h) => h.trim().toLowerCase());
  const at = (name: string) => header.indexOf(name);
  if (at('sku') < 0 || at('unit_cost') < 0) {
    throw new ToolInputError(
      'El CSV tiene que traer las columnas sku y unit_cost (y opcional currency_id).',
    );
  }
  return lines.slice(1).map((line) => {
    const cells = line.split(separator).map((cell) => cell.trim());
    return {
      sku: cells[at('sku')] ?? '',
      unit_cost: cells[at('unit_cost')] ?? '',
      currency_id:
        at('currency_id') >= 0 ? cells[at('currency_id')] : undefined,
    };
  });
}

export function parseCosts(input: CostRowInput[]): ParsedCosts {
  if (input.length > MAX_COST_ROWS) {
    throw new ToolInputError(`Hasta ${MAX_COST_ROWS} filas por carga.`);
  }
  const bySku = new Map<string, ParsedCosts['rows'][number]>();
  const errors: ParsedCosts['errors'] = [];
  const duplicates = new Set<string>();
  input.forEach((row, index) => {
    const line = index + 1;
    const sku = String(row.sku ?? '').trim();
    const cost = parseAmount(row.unit_cost);
    const currency = (row.currency_id ?? 'ARS').trim().toUpperCase() || 'ARS';
    if (!sku || sku.length > 100)
      return errors.push({ line, reason: 'SKU vacío o demasiado largo' });
    if (!Number.isFinite(cost) || cost <= 0)
      return errors.push({ line, reason: `costo inválido: ${row.unit_cost}` });
    if (!CURRENCIES.has(currency))
      return errors.push({ line, reason: `moneda no soportada: ${currency}` });
    if (bySku.has(sku)) duplicates.add(sku);
    bySku.set(sku, {
      sku,
      unit_cost: Math.round(cost * 100) / 100,
      currency_id: currency,
    });
  });
  return { rows: [...bySku.values()], errors, duplicates: [...duplicates] };
}
