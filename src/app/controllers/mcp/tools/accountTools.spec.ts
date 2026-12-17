import { searchApiCatalog } from './apiCatalog';
import { buildApiPath } from './accountTools';
import { ToolInputError } from './toolKit';

describe('buildApiPath', () => {
  it('fills placeholders and defaults {seller_id} to the account', () => {
    expect(buildApiPath('/users/{seller_id}', {}, '6863691')).toBe(
      '/users/6863691',
    );
    expect(
      buildApiPath('/orders/{order_id}/billing_info', { order_id: '123' }, '1'),
    ).toBe('/orders/123/billing_info');
  });

  it('escapes placeholder values so they cannot add path segments', () => {
    expect(
      buildApiPath('/items/{item_id}', { item_id: '../users/me' }, '1'),
    ).toBe('/items/..%2Fusers%2Fme');
  });

  it.each([
    'https://evil.test/x',
    '//evil.test/x',
    'items/MLA1',
    '/items/../../x',
    '/\\evil.test',
  ])('refuses anything that would leave api.mercadolibre.com: %s', (path) => {
    expect(() => buildApiPath(path, {}, '1')).toThrow(ToolInputError);
  });

  it('asks for missing placeholders', () => {
    expect(() => buildApiPath('/orders/{order_id}', {}, '1')).toThrow(
      '{order_id}',
    );
  });
});

describe('searchApiCatalog', () => {
  it('finds endpoints by plain words, ignoring accents', () => {
    expect(searchApiCatalog('reputación del vendedor')[0].path_template).toBe(
      '/users/{seller_id}',
    );
    expect(
      searchApiCatalog('datos para facturar al comprador')[0].path_template,
    ).toBe('/orders/{order_id}/billing_info');
    expect(
      searchApiCatalog('tracking del envío').map((e) => e.path_template),
    ).toContain('/shipments/{shipment_id}/history');
  });

  it('returns nothing for unrelated words', () => {
    expect(searchApiCatalog('xyz qwerty')).toEqual([]);
  });
});
