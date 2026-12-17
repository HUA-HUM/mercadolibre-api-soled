import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import {
  categoryOf,
  isPerception,
  isRateLimited,
  summarizeCharges,
  type ChargeRow,
} from './charges';
import { addDays, bucketOf, dayOf, resolvePeriod, todayAr } from './period';
import { parseAmount, parseCosts, csvToRows } from '../skuCosts';

describe('charges', () => {
  const row = (
    sub_type: string,
    amount: number,
    type = 'CHARGE',
    detail = '',
  ): ChargeRow => ({
    id: Math.random(),
    order_id: 1,
    type,
    sub_type,
    detail,
    amount,
    date: '2026-11-02',
  });

  it('classifies the sub types seen in Soled billing', () => {
    expect(categoryOf('CVFV', 'Cargo por vender')).toBe('comisiones');
    expect(categoryOf('BVFV', 'Bonificación cargo por vender')).toBe(
      'comisiones',
    );
    expect(categoryOf('CVFN', 'Costo por ofrecer cuotas')).toBe('cuotas');
    expect(categoryOf('CXD', 'Cargo por envíos de Mercado Libre')).toBe(
      'envios',
    );
    expect(
      categoryOf('CFWA', 'Cargo por servicio de almacenamiento Full'),
    ).toBe('full');
    expect(
      categoryOf('PADS', 'Cargo por campaña de publicidad de Product Ads'),
    ).toBe('publicidad');
    expect(categoryOf('CFBA', 'Cargo por stock antiguo en Full')).toBe('full');
    expect(categoryOf('CFCB', 'Cargo por servicio de colecta Full')).toBe(
      'full',
    );
    expect(categoryOf('CSSTEC', 'Cargo por Envíos Flex')).toBe('envios');
    expect(categoryOf('BDSD', 'Anulación del cargo por devolución')).toBe(
      'devoluciones',
    );
    expect(categoryOf('ZZZ', 'algo nuevo')).toBe('sin_clasificar');
  });

  it('keeps perceptions apart, by code or by wording', () => {
    expect(isPerception('CIRE', 'Percepción especial de IVA RG5319/2023')).toBe(
      true,
    );
    expect(
      isPerception(
        'IBNQ',
        ' Percepción de impuesto IIBB régimen general de Neuquén',
      ),
    ).toBe(true);
    expect(isPerception('CVFV', 'Cargo por vender')).toBe(false);
  });

  it('subtracts bonuses from the net and compares the total with what ML bills', () => {
    const report = summarizeCharges(
      '2026-11-01',
      {
        key: '2026-11-01',
        amount: 200,
        period: { date_from: '2026-11-01', date_to: '2026-11-30' },
        period_status: 'CLOSED',
      },
      [
        row('CVFV', 100),
        row('CDLIT', 50),
        row(
          'BDLIT',
          50,
          'BONUS',
          'Anulación del cargo por campaña de Publicidad de Seguidores',
        ),
        row('IIBB', 30, 'CHARGE', 'Percepción impuesto IIBB Buenos Aires'),
      ],
      5,
    );

    expect(report.charges).toBe(150);
    expect(report.bonuses).toBe(50);
    expect(report.net).toBe(100);
    expect(report.perceptions_total).toBe(30);
    expect(report.total_read).toBe(130);
    expect(report.by_category).toEqual({ comisiones: 100, publicidad: 0 });
    expect(report.warning).toContain('1 de 5');
    expect(report.warning).toContain('diferencia 70');
  });
});

describe('rate limits', () => {
  it('waits on a 429, and on the 400 that ML sometimes sends for it', () => {
    expect(
      isRateLimited(
        MeliApiException.fromMeliError(429, 'x', 'Too many', [], true),
      ),
    ).toBe(true);
    expect(
      isRateLimited(
        MeliApiException.fromMeliError(
          400,
          'x',
          'Http status error with code 429.',
        ),
      ),
    ).toBe(true);
    expect(
      isRateLimited(
        MeliApiException.fromMeliError(422, 'x', 'Validation error.'),
      ),
    ).toBe(false);
    expect(isRateLimited(new Error('429'))).toBe(false);
  });
});

describe('period', () => {
  const now = new Date('2026-12-17T02:00:00Z'); // 16/12 23:00 in Argentina

  it('uses the Argentina calendar day', () => {
    expect(todayAr(now)).toBe('2026-12-16');
    expect(dayOf('2026-12-17T01:30:00.000Z')).toBe('2026-12-16');
  });

  it('defaults to the last N days, inclusive', () => {
    expect(resolvePeriod(undefined, undefined, 7, 93, now)).toEqual({
      from: '2026-12-10',
      to: '2026-12-16',
    });
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('rejects bad dates, reversed periods and periods too long', () => {
    expect(() => resolvePeriod('2026-13-40', undefined, 7, 93, now)).toThrow();
    expect(() => resolvePeriod('2026-12-10', '2026-12-01', 7, 93, now)).toThrow(
      'posterior',
    );
    expect(() => resolvePeriod('2026-01-01', '2026-12-01', 7, 93, now)).toThrow(
      '93',
    );
  });

  it('groups by week starting Monday and by month', () => {
    expect(bucketOf('2026-12-17', 'week')).toBe('semana del 2026-12-14');
    expect(bucketOf('2026-12-14', 'week')).toBe('semana del 2026-12-14');
    expect(bucketOf('2026-12-17', 'month')).toBe('2026-12');
  });
});

describe('sku costs', () => {
  it('reads Argentine and plain amounts', () => {
    expect(parseAmount('1.234,56')).toBe(1234.56);
    expect(parseAmount('1234.56')).toBe(1234.56);
    expect(parseAmount('$ 2.500')).toBe(2500);
    expect(parseAmount(99)).toBe(99);
    expect(parseAmount('12.345.678')).toBe(12345678);
    expect(parseAmount('1.5')).toBe(1.5);
  });

  it('parses a semicolon CSV, defaults to ARS and keeps the last duplicate', () => {
    const parsed = parseCosts(
      csvToRows(
        'sku;unit_cost;currency_id\nA;100\nB;10,5;usd\nA;120\n;5\nC;-1',
      ),
    );

    expect(parsed.rows).toEqual([
      { sku: 'A', unit_cost: 120, currency_id: 'ARS' },
      { sku: 'B', unit_cost: 10.5, currency_id: 'USD' },
    ]);
    expect(parsed.duplicates).toEqual(['A']);
    expect(parsed.errors.map((e) => e.line)).toEqual([4, 5]);
  });

  it('requires the sku and unit_cost columns', () => {
    expect(() => csvToRows('codigo,precio\nA,1')).toThrow('sku y unit_cost');
  });
});
