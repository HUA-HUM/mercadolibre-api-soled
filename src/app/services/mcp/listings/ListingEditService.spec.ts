import type { IMeliHttpClient } from 'src/core/adapters/repositories/mercadolibre/http/IMeliHttpClient';
import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import type { IMcpStore } from '../McpStore';
import type { MeliReadService } from '../MeliReadService';
import { ListingEditService } from './ListingEditService';
import type { ItemAttribute, MeliListing } from './listingContent';

const notFound = () =>
  MeliApiException.fromMeliError(404, 'not_found', 'not found');

/** Mercado Libre in memory: attribute PUTs merge, picture PUTs replace. */
class FakeMeli {
  item: MeliListing = {
    id: 'MLA1',
    seller_id: 6863691,
    title: 'Reflector Solar 50w Blanco',
    family_name: 'Reflector Solar 50w',
    status: 'active',
    sold_quantity: 0,
    category_id: 'MLA_TEST',
    user_product_id: 'MLAU1',
    pictures: [{ id: 'P1' }, { id: 'P2' }],
    attributes: [
      { id: 'BRAND', value_id: '1', value_name: 'Soled' },
      { id: 'MODEL', value_id: null, value_name: 'Alpha' },
    ],
  };
  description: string | null = 'Texto viejo';
  siblings = [{ id: 'MLA2', status: 'active', sold_quantity: 0 }];
  writes: { method: string; path: string; body: unknown; params?: unknown }[] =
    [];
  failDescription = false;
  ignoreModel = false;

  read = {
    sellerId: '6863691',
    get: (path: string) => {
      if (path === '/items/MLA1')
        return Promise.resolve(structuredClone(this.item));
      if (path === '/items/MLA1/description') {
        return this.description === null
          ? Promise.reject(notFound())
          : Promise.resolve({ plain_text: this.description });
      }
      if (path === '/categories/MLA_TEST') {
        return Promise.resolve({ settings: { max_pictures_per_item: 4 } });
      }
      if (path === '/categories/MLA_TEST/attributes') {
        return Promise.resolve([
          {
            id: 'BRAND',
            name: 'Marca',
            value_type: 'string',
            tags: { required: true },
          },
          { id: 'MODEL', name: 'Modelo', value_type: 'string' },
          { id: 'POWER', name: 'Potencia', value_type: 'number_unit' },
        ]);
      }
      if (path.endsWith('/items/search')) {
        return Promise.resolve({
          results: ['MLA1', ...this.siblings.map((s) => s.id)],
        });
      }
      return Promise.reject(notFound());
    },
    fetchItems: (ids: string[]) =>
      Promise.resolve({
        items: this.siblings.filter((s) => ids.includes(s.id)),
        missing: [],
      }),
  } as unknown as MeliReadService;

  http = {
    put: (
      path: string,
      body: Record<string, unknown>,
      config?: { params?: unknown },
    ) => {
      this.writes.push({ method: 'PUT', path, body, params: config?.params });
      if (path === '/items/MLA1/description') {
        if (this.failDescription) {
          return Promise.reject(
            MeliApiException.fromMeliError(400, 'bad', 'Validation error', [
              {
                code: 'item.description.type.invalid',
                type: 'error',
                message: 'Invalid text',
              },
            ]),
          );
        }
        this.description = body.plain_text as string;
        return Promise.resolve({});
      }
      if (body.family_name) this.item.family_name = body.family_name as string;
      if (body.attributes) {
        for (const change of body.attributes as ItemAttribute[]) {
          if (this.ignoreModel && change.id === 'MODEL') continue;
          const existing = this.item.attributes.find((a) => a.id === change.id);
          const value = {
            id: change.id,
            value_id: change.value_id ?? null,
            value_name: change.value_name ?? null,
          };
          if (existing) Object.assign(existing, value);
          else this.item.attributes.push(value);
        }
      }
      if (body.pictures) {
        this.item.pictures = (
          body.pictures as { id?: string; source?: string }[]
        ).map((p, i) => ({ id: p.id ?? `NEW${i}` }));
      }
      return Promise.resolve(this.item);
    },
    post: (path: string, body: Record<string, unknown>) => {
      this.writes.push({ method: 'POST', path, body });
      this.description = body.plain_text as string;
      return Promise.resolve({});
    },
  } as unknown as IMeliHttpClient;
}

class MemoryStore {
  values = new Map<string, unknown>();
  lists = new Map<string, string[]>();
  set(key: string, value: unknown) {
    this.values.set(key, structuredClone(value));
    return Promise.resolve();
  }
  get<T>(key: string) {
    return Promise.resolve((this.values.get(key) as T) ?? null);
  }
  take<T>(key: string) {
    const value = this.values.get(key) as T;
    this.values.delete(key);
    return Promise.resolve(value ?? null);
  }
  push(list: string, value: string, max: number) {
    this.lists.set(
      list,
      [value, ...(this.lists.get(list) ?? [])].slice(0, max),
    );
    return Promise.resolve();
  }
  range(list: string, count: number) {
    return Promise.resolve((this.lists.get(list) ?? []).slice(0, count));
  }
}

function setup() {
  const meli = new FakeMeli();
  const store = new MemoryStore();
  const service = new ListingEditService(
    meli.read,
    meli.http,
    store as unknown as IMcpStore,
  );
  return { meli, store, service };
}

describe('ListingEditService', () => {
  it('previews without writing, then applies, verifies and records the edit', async () => {
    const { meli, service } = setup();

    const preview = await service.preview('MLA1', {
      title: 'Reflector Solar 50w Con Panel',
      description: 'Nuevo texto',
      attributes: [{ id: 'POWER', value: '50 W' }],
      pictures: { remove: ['P2'], add: ['https://example.com/a.jpg'] },
    });
    expect(meli.writes).toEqual([]);
    expect(preview.warnings?.join(' ')).toContain('MLA2');

    const result = await service.confirm(preview.preview_id);

    expect(meli.writes).toEqual([
      {
        method: 'PUT',
        path: '/items/MLA1',
        body: {
          family_name: 'Reflector Solar 50w Con Panel',
          attributes: [{ id: 'POWER', value_name: '50 W' }],
          pictures: [{ id: 'P1' }, { source: 'https://example.com/a.jpg' }],
        },
        params: undefined,
      },
      {
        method: 'PUT',
        path: '/items/MLA1/description',
        body: { plain_text: 'Nuevo texto' },
        params: { api_version: 2 },
      },
    ]);
    expect(result.status).toBe('aplicado');
    expect((await service.history('MLA1')).edits).toHaveLength(1);
  });

  it('uses each preview once', async () => {
    const { service } = setup();
    const preview = await service.preview('MLA1', { description: 'Otro' });
    await service.confirm(preview.preview_id);
    await expect(service.confirm(preview.preview_id)).rejects.toThrow(
      'ya se usó',
    );
  });

  it('refuses to apply when the listing changed after the preview', async () => {
    const { meli, service } = setup();
    const preview = await service.preview('MLA1', {
      attributes: [{ id: 'MODEL', value: 'Beta' }],
    });
    meli.item.attributes[1].value_name = 'Gamma';

    await expect(service.confirm(preview.preview_id)).rejects.toThrow(
      'atributo MODEL',
    );
    expect(meli.writes).toEqual([]);
  });

  it('creates the description with POST when there is none', async () => {
    const { meli, service } = setup();
    meli.description = null;
    const preview = await service.preview('MLA1', { description: 'Primera' });
    await service.confirm(preview.preview_id);
    expect(meli.writes.map((w) => `${w.method} ${w.path}`)).toEqual([
      'POST /items/MLA1/description',
    ]);
  });

  it('reports what ML did not leave as asked', async () => {
    const { meli, service } = setup();
    meli.ignoreModel = true;
    meli.failDescription = true;
    const preview = await service.preview('MLA1', {
      description: 'Nuevo',
      attributes: [{ id: 'MODEL', value: 'Beta' }],
    });

    const result = await service.confirm(preview.preview_id);

    expect(result.status).toBe('aplicado_con_diferencias');
    expect(result.not_applied).toEqual(['atributo MODEL: quedó Alpha']);
    expect(String(result.errors)).toContain('Invalid text');
  });

  it('puts an edit back', async () => {
    const { meli, service } = setup();
    const first = await service.preview('MLA1', {
      description: 'Nuevo',
      attributes: [
        { id: 'MODEL', value: 'Beta' },
        { id: 'POWER', value: '50 W' },
      ],
      pictures: { main: 'P2' },
    });
    const applied = await service.confirm(first.preview_id);

    const revert = await service.previewRevert(String(applied.edit_id));
    await service.confirm(revert.preview_id);

    expect(meli.description).toBe('Texto viejo');
    expect(meli.item.pictures.map((p) => p.id)).toEqual(['P1', 'P2']);
    expect(meli.item.attributes.find((a) => a.id === 'MODEL')?.value_name).toBe(
      'Alpha',
    );
    expect(meli.item.attributes.find((a) => a.id === 'POWER')).toMatchObject({
      value_id: null,
      value_name: null,
    });
    const { edits } = await service.history();
    expect(edits[0].reverts).toBe(applied.edit_id);
  });

  it('blocks the title when a listing of the same product has sales', async () => {
    const { meli, service } = setup();
    meli.siblings[0].sold_quantity = 4;
    await expect(
      service.preview('MLA1', { title: 'Nuevo título' }),
    ).rejects.toThrow('MLA2');
  });

  it('says so when nothing would change', async () => {
    const { service } = setup();
    await expect(
      service.preview('MLA1', {
        attributes: [{ id: 'model', value: 'alpha' }],
      }),
    ).rejects.toThrow('No hay cambios');
  });
});
