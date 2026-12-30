import { ToolInputError } from 'src/app/controllers/mcp/tools/toolKit';
import type {
  CategoryAttribute,
  CategoryRules,
  ItemAttribute,
} from './listingContent';

export interface AttributeChange {
  id: string;
  /** Value as text; for list attributes it must match one of the allowed values. */
  value?: string;
  value_id?: string;
  /** Mark it "no aplica" (value_id -1). */
  not_applicable?: boolean;
  /** Remove the value: the attribute stays, empty. */
  clear?: boolean;
}

export interface PictureChange {
  /** URLs of new pictures, added after the current ones. */
  add?: string[];
  /** Ids of current pictures to take out. */
  remove?: string[];
  /** Id or URL of the picture to show first. */
  main?: string;
  /** The whole final list, in order: current ids and/or new URLs. */
  order?: string[];
}

export interface ListingChanges {
  title?: string;
  description?: string;
  attributes?: AttributeChange[];
  pictures?: PictureChange;
}

export interface AttributeValue {
  value_id: string | null;
  value_name: string | null;
}

/** The touched parts of a listing, as they were or as they will be. */
export interface ListingSnapshot {
  title?: { field: 'family_name' | 'title'; value: string };
  /** null: the listing has no description. */
  description?: string | null;
  /** null: the attribute is not on the listing. */
  attributes?: Record<string, AttributeValue | null>;
  /** Picture ids; new pictures appear as their URL. */
  pictures?: string[];
}

/** Everything wrong with a requested edit, reported at once. */
export class EditProblems extends ToolInputError {
  constructor(readonly problems: string[]) {
    super(
      problems.length === 1
        ? problems[0]
        : `No se puede armar el cambio:\n- ${problems.join('\n- ')}`,
    );
  }
}

/** Attributes ML lets us change but this MCP won't. */
export const PROTECTED_ATTRIBUTES: Record<string, string> = {
  SELLER_SKU:
    'el SKU vincula la publicación con el actualizador de precio y stock de Coresa: no se cambia desde acá.',
  ITEM_CONDITION: 'la condición (nuevo/usado) no se cambia desde acá.',
};

const URL_PATTERN = /^https?:\/\/[^\s]+$/i;
const HTML_TAG = /<\/?[a-z][^>]*>/i;
const EMOJI = /\p{Extended_Pictographic}/u;

export const isUrl = (entry: string) => URL_PATTERN.test(entry);

export function normalizeText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanTitle(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

export function titleProblems(title: string, maxLength: number): string[] {
  if (!title) return ['El título no puede quedar vacío.'];
  if (title.length > maxLength) {
    return [
      `El título tiene ${title.length} caracteres; la categoría permite ${maxLength}.`,
    ];
  }
  return [];
}

export function cleanDescription(raw: string): string {
  return raw.replace(/\r\n?/g, '\n').trim();
}

/** ML only takes plain text: no HTML and no emojis. */
export function descriptionProblems(text: string, maxLength: number): string[] {
  const problems: string[] = [];
  if (text.length > maxLength) {
    problems.push(
      `La descripción tiene ${text.length} caracteres; el máximo es ${maxLength}.`,
    );
  }
  const tag = HTML_TAG.exec(text);
  if (tag) {
    problems.push(
      `La descripción tiene que ser texto plano: sacá "${tag[0]}" (posición ${tag.index}).`,
    );
  }
  const emoji = EMOJI.exec(text);
  if (emoji) {
    problems.push(
      `Mercado Libre no acepta emojis en la descripción: sacá "${emoji[0]}" (posición ${emoji.index}).`,
    );
  }
  return problems;
}

function valueOf(attribute: ItemAttribute | undefined): AttributeValue | null {
  return attribute
    ? { value_id: attribute.value_id, value_name: attribute.value_name }
    : null;
}

export function sameAttributeValue(
  a: AttributeValue | null | undefined,
  b: AttributeValue | null | undefined,
): boolean {
  const empty = (v: AttributeValue | null | undefined) =>
    !v ||
    (v.value_id === null && (v.value_name === null || v.value_name === ''));
  if (empty(a) || empty(b)) return empty(a) && empty(b);
  if (a!.value_id && b!.value_id) return a!.value_id === b!.value_id;
  return (
    normalizeText(a!.value_name ?? '') === normalizeText(b!.value_name ?? '')
  );
}

function allowedList(definition: CategoryAttribute): string {
  const names = (definition.values ?? []).map((value) => value.name);
  return (
    names.slice(0, 15).join(', ') +
    (names.length > 15
      ? `… (${names.length} en total; get_category_attributes los lista)`
      : '')
  );
}

/** Turns one requested change into the body ML expects, or a problem. */
function resolveAttribute(
  change: AttributeChange,
  definition: CategoryAttribute,
): { body: Record<string, unknown>; value: AttributeValue } | string {
  const label = `${definition.name} (${definition.id})`;
  const tags = definition.tags ?? {};
  if (PROTECTED_ATTRIBUTES[definition.id])
    return `${label}: ${PROTECTED_ATTRIBUTES[definition.id]}`;
  if (tags.read_only || tags.fixed)
    return `${label} lo calcula Mercado Libre y no se puede editar.`;

  const modes = [
    change.value !== undefined,
    change.value_id !== undefined,
    change.not_applicable,
    change.clear,
  ].filter(Boolean);
  if (modes.length !== 1)
    return `${label}: indicá uno solo de value, value_id, not_applicable o clear.`;

  if (change.clear || change.not_applicable) {
    if (tags.required || tags.catalog_required)
      return `${label} es obligatorio en la categoría: no se puede vaciar.`;
    if (change.not_applicable && tags.allow_variations)
      return `${label} no admite "no aplica".`;
    const value = change.clear
      ? { value_id: null, value_name: null }
      : { value_id: '-1', value_name: null };
    return { body: { id: definition.id, ...value }, value };
  }

  if (change.value_id !== undefined) {
    const known = definition.values?.find((v) => v.id === change.value_id);
    if (definition.values?.length && !known)
      return `${label}: el value_id ${change.value_id} no es un valor de la categoría.`;
    const value = {
      value_id: change.value_id,
      value_name: known?.name ?? null,
    };
    return { body: { id: definition.id, value_id: change.value_id }, value };
  }

  const text = (change.value ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return `${label}: el valor está vacío; para vaciarlo usá clear.`;
  if (
    definition.value_max_length &&
    text.length > definition.value_max_length
  ) {
    return `${label}: el valor supera ${definition.value_max_length} caracteres.`;
  }
  const match = definition.values?.find(
    (v) => normalizeText(v.name) === normalizeText(text),
  );
  if (match) {
    return {
      body: { id: definition.id, value_id: match.id, value_name: match.name },
      value: { value_id: match.id, value_name: match.name },
    };
  }
  if (definition.value_type === 'list' || definition.value_type === 'boolean') {
    return `${label}: "${text}" no es un valor permitido. Opciones: ${allowedList(definition)}.`;
  }
  return {
    body: { id: definition.id, value_name: text },
    value: { value_id: null, value_name: text },
  };
}

export interface AttributePlan {
  body: Record<string, unknown>[];
  before: Record<string, AttributeValue | null>;
  after: Record<string, AttributeValue | null>;
  problems: string[];
}

export function planAttributes(
  changes: AttributeChange[],
  current: ItemAttribute[],
  rules: CategoryRules,
): AttributePlan {
  const plan: AttributePlan = { body: [], before: {}, after: {}, problems: [] };
  const byId = new Map(current.map((attribute) => [attribute.id, attribute]));
  const seen = new Set<string>();
  for (const change of changes) {
    const id = change.id.trim().toUpperCase();
    if (seen.has(id)) {
      plan.problems.push(`${id} aparece dos veces.`);
      continue;
    }
    seen.add(id);
    const definition = rules.attributes.get(id);
    if (!definition) {
      plan.problems.push(
        `${id} no es un atributo de la categoría (get_category_attributes lista los que hay).`,
      );
      continue;
    }
    const resolved = resolveAttribute(change, definition);
    if (typeof resolved === 'string') {
      plan.problems.push(resolved);
      continue;
    }
    const before = valueOf(byId.get(id));
    if (sameAttributeValue(before, resolved.value)) continue;
    plan.body.push(resolved.body);
    plan.before[id] = before;
    plan.after[id] = resolved.value;
  }
  return plan;
}

export interface PicturePlan {
  final: string[];
  problems: string[];
}

export function planPictures(
  change: PictureChange,
  currentIds: string[],
  maxPictures: number,
): PicturePlan {
  const problems: string[] = [];
  const current = new Set(currentIds);
  const checkEntry = (entry: string) => {
    if (!current.has(entry) && !isUrl(entry)) {
      problems.push(
        `"${entry}" no es una foto actual de la publicación ni una URL http(s).`,
      );
    }
  };

  let final: string[];
  if (change.order) {
    if (change.add || change.remove || change.main) {
      problems.push(
        'Con order va la lista completa: no combines order con add, remove o main.',
      );
    }
    change.order.forEach(checkEntry);
    final = [...change.order];
  } else {
    for (const id of change.remove ?? []) {
      if (!current.has(id))
        problems.push(`La foto ${id} no está en la publicación.`);
    }
    for (const url of change.add ?? []) {
      if (!isUrl(url)) problems.push(`"${url}" no es una URL http(s).`);
    }
    const removed = new Set(change.remove ?? []);
    final = [
      ...currentIds.filter((id) => !removed.has(id)),
      ...(change.add ?? []),
    ];
    if (change.main) {
      const index = final.indexOf(change.main);
      if (index < 0)
        problems.push(
          `La foto principal ${change.main} no queda en la publicación.`,
        );
      else
        final = [
          change.main,
          ...final.slice(0, index),
          ...final.slice(index + 1),
        ];
    }
  }

  if (new Set(final).size !== final.length)
    problems.push('Hay fotos repetidas.');
  if (final.length === 0)
    problems.push('La publicación tiene que quedar con al menos una foto.');
  if (final.length > maxPictures)
    problems.push(
      `Quedarían ${final.length} fotos; la categoría permite ${maxPictures}.`,
    );
  return { final, problems };
}

export function picturesBody(final: string[]) {
  return final.map((entry) =>
    isUrl(entry) ? { source: entry } : { id: entry },
  );
}

/** Names of the parts whose current value differs from the expected one. */
export function changedParts(
  expected: ListingSnapshot,
  current: ListingSnapshot,
): string[] {
  const parts: string[] = [];
  if (expected.title && expected.title.value !== current.title?.value)
    parts.push('título');
  if (
    expected.description !== undefined &&
    (expected.description ?? '') !== (current.description ?? '')
  ) {
    parts.push('descripción');
  }
  for (const [id, value] of Object.entries(expected.attributes ?? {})) {
    if (!sameAttributeValue(value, current.attributes?.[id]))
      parts.push(`atributo ${id}`);
  }
  if (
    expected.pictures &&
    expected.pictures.join(',') !== (current.pictures ?? []).join(',')
  ) {
    parts.push('fotos');
  }
  return parts;
}

/** Body that puts the attributes back as they were. */
export function restoreAttributesBody(
  before: Record<string, AttributeValue | null>,
) {
  return Object.entries(before).map(([id, value]) => {
    if (!value || (value.value_id === null && value.value_name === null)) {
      return { id, value_id: null, value_name: null };
    }
    if (value.value_id) return { id, value_id: value.value_id };
    return { id, value_name: value.value_name };
  });
}

export function displayAttribute(
  value: AttributeValue | null | undefined,
): string {
  if (!value || (value.value_id === null && !value.value_name))
    return '(vacío)';
  if (value.value_id === '-1') return 'no aplica';
  return value.value_name ?? value.value_id ?? '(vacío)';
}
