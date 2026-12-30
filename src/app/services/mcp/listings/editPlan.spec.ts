import {
  changedParts,
  cleanDescription,
  descriptionProblems,
  planAttributes,
  planPictures,
  picturesBody,
  restoreAttributesBody,
  sameAttributeValue,
  titleProblems,
} from './editPlan';
import type { CategoryAttribute, CategoryRules } from './listingContent';
import { editability, type MeliListing } from './listingContent';

const attribute = (
  definition: Partial<CategoryAttribute> & { id: string },
): CategoryAttribute => ({
  name: definition.id,
  value_type: 'string',
  ...definition,
});

const rules: CategoryRules = {
  maxTitleLength: 60,
  maxPictures: 4,
  maxDescriptionLength: 50000,
  attributes: new Map(
    [
      attribute({ id: 'BRAND', tags: { required: true } }),
      attribute({ id: 'MODEL' }),
      attribute({ id: 'POWER', value_type: 'number_unit' }),
      attribute({
        id: 'IS_WATERPROOF',
        value_type: 'boolean',
        values: [
          { id: '242085', name: 'Sí' },
          { id: '242084', name: 'No' },
        ],
      }),
      attribute({
        id: 'LIGHT_COLOR',
        values: [{ id: '5247680', name: 'Blanco frío' }],
      }),
      attribute({
        id: 'LISTING_SCORE',
        value_type: 'list',
        tags: { read_only: true },
      }),
      attribute({ id: 'LIGHTS_COLOR', tags: { allow_variations: true } }),
    ].map((a) => [a.id, a]),
  ),
};

const current = [
  { id: 'BRAND', value_id: '1005978', value_name: 'Soled' },
  { id: 'MODEL', value_id: null, value_name: 'Alpha1200x' },
  { id: 'IS_WATERPROOF', value_id: '242085', value_name: 'Sí' },
];

describe('planAttributes', () => {
  it('sends only what changes and matches list values without accents or case', () => {
    const plan = planAttributes(
      [
        { id: 'model', value: 'Alpha1200x' },
        { id: 'IS_WATERPROOF', value: 'no' },
        { id: 'LIGHT_COLOR', value: 'blanco frio' },
        { id: 'POWER', value: '100 W' },
      ],
      current,
      rules,
    );

    expect(plan.problems).toEqual([]);
    expect(plan.body).toEqual([
      { id: 'IS_WATERPROOF', value_id: '242084', value_name: 'No' },
      { id: 'LIGHT_COLOR', value_id: '5247680', value_name: 'Blanco frío' },
      { id: 'POWER', value_name: '100 W' },
    ]);
    expect(plan.before.IS_WATERPROOF).toEqual({
      value_id: '242085',
      value_name: 'Sí',
    });
    expect(plan.before.POWER).toBeNull();
  });

  it('uses null to clear and -1 for "no aplica", as ML documents', () => {
    const plan = planAttributes(
      [
        { id: 'MODEL', clear: true },
        { id: 'POWER', not_applicable: true },
      ],
      current,
      rules,
    );

    expect(plan.body).toEqual([
      { id: 'MODEL', value_id: null, value_name: null },
      { id: 'POWER', value_id: '-1', value_name: null },
    ]);
  });

  it('reports every problem at once', () => {
    const plan = planAttributes(
      [
        { id: 'BRAND', clear: true },
        { id: 'LISTING_SCORE', value: '5' },
        { id: 'IS_WATERPROOF', value: 'Tal vez' },
        { id: 'LIGHTS_COLOR', not_applicable: true },
        { id: 'NOPE', value: 'x' },
        { id: 'MODEL', value: 'A', clear: true },
        { id: 'POWER', value: '1 W' },
        { id: 'POWER', value: '2 W' },
      ],
      current,
      rules,
    );

    expect(plan.problems).toHaveLength(7);
    expect(plan.problems.join(' ')).toContain('obligatorio');
    expect(plan.problems.join(' ')).toContain('lo calcula Mercado Libre');
    expect(plan.problems.join(' ')).toContain('Opciones: Sí, No');
    expect(plan.problems.join(' ')).toContain('aparece dos veces');
  });
});

describe('protected attributes', () => {
  it('never changes the SKU or the condition', () => {
    const withProtected: CategoryRules = {
      ...rules,
      attributes: new Map([
        ...rules.attributes,
        ['SELLER_SKU', attribute({ id: 'SELLER_SKU', tags: { hidden: true } })],
        [
          'ITEM_CONDITION',
          attribute({
            id: 'ITEM_CONDITION',
            value_type: 'list',
            values: [{ id: '2230581', name: 'Usado' }],
          }),
        ],
      ]),
    };
    const plan = planAttributes(
      [
        { id: 'SELLER_SKU', value: 'X' },
        { id: 'ITEM_CONDITION', value: 'Usado' },
      ],
      current,
      withProtected,
    );
    expect(plan.body).toEqual([]);
    expect(plan.problems.join(' ')).toContain('Coresa');
    expect(plan.problems.join(' ')).toContain('condición');
  });
});

describe('planPictures', () => {
  const ids = ['A', 'B', 'C'];

  it('removes, adds after the current ones and moves the main picture first', () => {
    const plan = planPictures(
      {
        remove: ['B'],
        add: ['https://x.com/n.jpg'],
        main: 'https://x.com/n.jpg',
      },
      ids,
      4,
    );

    expect(plan.problems).toEqual([]);
    expect(plan.final).toEqual(['https://x.com/n.jpg', 'A', 'C']);
    expect(picturesBody(plan.final)).toEqual([
      { source: 'https://x.com/n.jpg' },
      { id: 'A' },
      { id: 'C' },
    ]);
  });

  it('takes a full order', () => {
    expect(planPictures({ order: ['C', 'A'] }, ids, 4).final).toEqual([
      'C',
      'A',
    ]);
  });

  it('refuses unknown ids, bad URLs, too many, none, and order mixed with add', () => {
    expect(
      planPictures({ remove: ['Z'] }, ids, 4).problems.join(' '),
    ).toContain('no está');
    expect(
      planPictures({ add: ['ftp://x'] }, ids, 4).problems.join(' '),
    ).toContain('URL');
    expect(
      planPictures({ add: ['https://a', 'https://b'] }, ids, 4).problems.join(
        ' ',
      ),
    ).toContain('permite 4');
    expect(planPictures({ remove: ids }, ids, 4).problems.join(' ')).toContain(
      'al menos una',
    );
    expect(
      planPictures({ order: ['A'], add: ['https://a'] }, ids, 4).problems.join(
        ' ',
      ),
    ).toContain('no combines');
  });
});

describe('texts', () => {
  it('limits the title to the category length', () => {
    expect(titleProblems('x'.repeat(61), 60)[0]).toContain('61');
    expect(titleProblems('', 60)[0]).toContain('vacío');
  });

  it('rejects HTML and emojis in descriptions and normalizes line breaks', () => {
    expect(cleanDescription('a\r\nb\r')).toBe('a\nb');
    expect(descriptionProblems('Hola <br> chau', 50000)[0]).toContain('<br>');
    expect(descriptionProblems('Hola 😀', 50000)[0]).toContain('emojis');
    expect(descriptionProblems('Hola - 100% LED', 50000)).toEqual([]);
  });
});

describe('snapshots', () => {
  it('compares attribute values by id, then by name', () => {
    expect(
      sameAttributeValue(
        { value_id: '1', value_name: 'A' },
        { value_id: '1', value_name: 'a' },
      ),
    ).toBe(true);
    expect(
      sameAttributeValue(
        { value_id: null, value_name: 'Blanco Frío' },
        { value_id: null, value_name: 'blanco frio' },
      ),
    ).toBe(true);
    expect(sameAttributeValue(null, { value_id: null, value_name: null })).toBe(
      true,
    );
    expect(sameAttributeValue(null, { value_id: '-1', value_name: null })).toBe(
      false,
    );
  });

  it('names the parts that moved since the preview', () => {
    expect(
      changedParts(
        {
          title: { field: 'family_name', value: 'A' },
          description: 'x',
          attributes: { MODEL: null },
          pictures: ['1', '2'],
        },
        {
          title: { field: 'family_name', value: 'B' },
          description: 'x',
          attributes: { MODEL: { value_id: null, value_name: 'M' } },
          pictures: ['2', '1'],
        },
      ),
    ).toEqual(['título', 'atributo MODEL', 'fotos']);
  });

  it('puts attributes back, clearing the ones that were not there', () => {
    expect(
      restoreAttributesBody({
        MODEL: { value_id: null, value_name: 'Alpha' },
        IS_WATERPROOF: { value_id: '242085', value_name: 'Sí' },
        POWER: null,
      }),
    ).toEqual([
      { id: 'MODEL', value_name: 'Alpha' },
      { id: 'IS_WATERPROOF', value_id: '242085' },
      { id: 'POWER', value_id: null, value_name: null },
    ]);
  });
});

describe('editability', () => {
  const listing = (over: Partial<MeliListing>): MeliListing => ({
    id: 'MLA1',
    seller_id: 1,
    title: 'T',
    family_name: 'T',
    status: 'active',
    sold_quantity: 0,
    category_id: 'MLA2',
    pictures: [],
    attributes: [],
    ...over,
  });

  it('blocks the title when any listing of the same product has sales', () => {
    const result = editability(listing({}), [
      {
        item_id: 'MLA9',
        status: 'active',
        sold_quantity: 3,
        catalog_listing: false,
      },
    ]);
    expect(result.title).toContain('MLA9');
    expect(result.attributes).toBeNull();
    expect(result.description).toBeNull();
  });

  it('sends catalog listings to their related listing', () => {
    const result = editability(
      listing({ catalog_listing: true, item_relations: [{ id: 'MLA5' }] }),
      [],
    );
    expect(result.pictures).toContain('MLA5');
    expect(result.description).toBeNull();
  });
});
