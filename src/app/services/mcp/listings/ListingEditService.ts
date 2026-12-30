import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  ToolInputError,
  describeMeliError,
} from 'src/app/controllers/mcp/tools/toolKit';
import type { IMeliHttpClient } from 'src/core/adapters/repositories/mercadolibre/http/IMeliHttpClient';
import { MeliApiException } from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import type { IMcpStore } from '../McpStore';
import { MeliReadService } from '../MeliReadService';
import {
  type AttributeValue,
  EditProblems,
  PROTECTED_ATTRIBUTES,
  type ListingChanges,
  type ListingSnapshot,
  changedParts,
  cleanDescription,
  cleanTitle,
  descriptionProblems,
  displayAttribute,
  isUrl,
  planAttributes,
  planPictures,
  picturesBody,
  restoreAttributesBody,
  sameAttributeValue,
  titleProblems,
} from './editPlan';
import {
  type MeliListing,
  type Sibling,
  attributeView,
  categoryRules,
  currentTitle,
  editability,
  readDescription,
  readListing,
  siblingsOf,
  titleField,
} from './listingContent';

const PREVIEW_SECONDS = 60 * 60;
const EDIT_KEEP_SECONDS = 180 * 24 * 60 * 60;
const HISTORY_MAX = 500;
const ITEM_HISTORY_MAX = 50;
const PREVIEW_TEXT = 400;

interface EditPlan {
  preview_id: string;
  item_id: string;
  created_at: string;
  /** Set when this plan puts back an earlier edit. */
  reverts?: string;
  before: ListingSnapshot;
  after: ListingSnapshot;
  item_body: Record<string, unknown> | null;
  had_description: boolean;
  siblings: string[];
}

export interface ListingEdit {
  edit_id: string;
  item_id: string;
  at: string;
  reverts?: string;
  before: ListingSnapshot;
  /** As read back from ML right after the change. */
  after: ListingSnapshot;
  /** Parts ML did not leave as requested. */
  not_applied: string[];
  errors: string[];
  siblings: string[];
}

const excerpt = (text: string | null | undefined) =>
  text == null
    ? null
    : text.length > PREVIEW_TEXT
      ? `${text.slice(0, PREVIEW_TEXT)}… (${text.length} caracteres)`
      : text;

/**
 * Edits title, description, attributes and pictures of one listing in two
 * steps (preview, then confirm), keeps what each edit replaced so it can be
 * put back, and refuses to apply a preview if the listing changed meanwhile.
 */
@Injectable()
export class ListingEditService {
  constructor(
    private readonly meli: MeliReadService,
    @Inject('IMeliHttpClient') private readonly http: IMeliHttpClient,
    @Inject('IMcpStore') private readonly store: IMcpStore,
  ) {}

  async content(itemId: string) {
    const item = await readListing(this.meli, itemId);
    const [rules, siblings, description] = await Promise.all([
      categoryRules(this.meli, item.category_id),
      siblingsOf(this.meli, item),
      readDescription(this.meli, itemId),
    ]);
    const editable = editability(item, siblings);
    return {
      item_id: item.id,
      status: item.status,
      permalink: item.permalink,
      title: item.title,
      family_name: item.family_name ?? null,
      title_note: item.family_name
        ? 'Modelo User Products: el título que se edita es family_name; Mercado Libre arma el título visible con family_name y atributos como el color.'
        : undefined,
      sold_quantity: item.sold_quantity,
      catalog_listing: item.catalog_listing === true,
      category_id: item.category_id,
      limits: {
        title_max_length: rules.maxTitleLength,
        max_pictures: rules.maxPictures,
        description_max_length: rules.maxDescriptionLength,
      },
      description,
      pictures: item.pictures.map((picture, index) => ({
        position: index + 1,
        id: picture.id,
        url: picture.secure_url,
        size: picture.size,
      })),
      attributes: item.attributes.map((attribute) =>
        attributeView(attribute, rules),
      ),
      cannot_edit: Object.fromEntries(
        Object.entries(editable).filter(([, reason]) => reason !== null),
      ),
      shared_with: siblings.length
        ? {
            note: 'Título, atributos y fotos se copian solos a estas publicaciones del mismo producto. La descripción no.',
            items: siblings,
          }
        : undefined,
    };
  }

  /** Category attributes with their allowed values, to know what to send. */
  async categoryAttributes(
    itemId: string,
    ids?: string[],
    onlyMissing = false,
  ) {
    const item = await readListing(this.meli, itemId);
    const rules = await categoryRules(this.meli, item.category_id);
    const filled = new Map(item.attributes.map((a) => [a.id, a]));
    const wanted = ids?.map((id) => id.trim().toUpperCase());
    const rows = [...rules.attributes.values()]
      .filter(
        (a) => !a.tags?.hidden || filled.has(a.id) || wanted?.includes(a.id),
      )
      .filter((a) => !wanted || wanted.includes(a.id))
      .filter((a) => !onlyMissing || !filled.get(a.id)?.value_name)
      .map((a) => ({
        id: a.id,
        name: a.name,
        type: a.value_type,
        required: Boolean(a.tags?.required || a.tags?.catalog_required),
        editable: !(
          a.tags?.read_only ||
          a.tags?.fixed ||
          PROTECTED_ATTRIBUTES[a.id]
        ),
        current: filled.has(a.id) ? displayAttribute(filled.get(a.id)) : null,
        values: a.values?.length
          ? a.value_type === 'list' || a.value_type === 'boolean'
            ? a.values.map((v) => ({ id: v.id, name: v.name }))
            : `sugeridos: ${a.values
                .slice(0, 10)
                .map((v) => v.name)
                .join(', ')}${a.values.length > 10 ? '…' : ''}`
          : undefined,
        units: a.allowed_units?.map((u) => u.id),
      }));
    return {
      item_id: item.id,
      category_id: item.category_id,
      attributes: rows,
    };
  }

  async preview(itemId: string, changes: ListingChanges) {
    const touches = (Object.keys(changes) as (keyof ListingChanges)[]).filter(
      (key) => changes[key] !== undefined,
    );
    if (touches.length === 0) {
      throw new ToolInputError(
        'Indicá qué cambiar: title, description, attributes o pictures.',
      );
    }
    const item = await readListing(this.meli, itemId);
    const needsSiblings = touches.some((key) => key !== 'description');
    const [rules, siblings, description] = await Promise.all([
      categoryRules(this.meli, item.category_id),
      needsSiblings
        ? siblingsOf(this.meli, item)
        : Promise.resolve([] as Sibling[]),
      changes.description !== undefined
        ? readDescription(this.meli, itemId)
        : Promise.resolve(null),
    ]);
    const editable = editability(item, siblings);
    const problems: string[] = [];
    const before: ListingSnapshot = {};
    const after: ListingSnapshot = {};
    const body: Record<string, unknown> = {};

    if (changes.title !== undefined) {
      const title = cleanTitle(changes.title);
      if (editable.title) problems.push(editable.title);
      else if (title !== currentTitle(item)) {
        problems.push(...titleProblems(title, rules.maxTitleLength));
        const field = titleField(item);
        before.title = { field, value: currentTitle(item) };
        after.title = { field, value: title };
        body[field] = title;
      }
    }

    if (changes.description !== undefined) {
      const text = cleanDescription(changes.description);
      if (editable.description) problems.push(editable.description);
      else if (text !== (description ?? '')) {
        problems.push(...descriptionProblems(text, rules.maxDescriptionLength));
        if (!text) problems.push('La descripción no puede quedar vacía.');
        before.description = description;
        after.description = text;
      }
    }

    if (changes.attributes !== undefined) {
      if (editable.attributes) problems.push(editable.attributes);
      else {
        const plan = planAttributes(changes.attributes, item.attributes, rules);
        problems.push(...plan.problems);
        if (plan.body.length) {
          before.attributes = plan.before;
          after.attributes = plan.after;
          body.attributes = plan.body;
        }
      }
    }

    if (changes.pictures !== undefined) {
      if (editable.pictures) problems.push(editable.pictures);
      else {
        const currentIds = item.pictures.map((p) => p.id);
        const plan = planPictures(
          changes.pictures,
          currentIds,
          rules.maxPictures,
        );
        problems.push(...plan.problems);
        if (plan.final.join(',') !== currentIds.join(',')) {
          before.pictures = currentIds;
          after.pictures = plan.final;
          body.pictures = picturesBody(plan.final);
        }
      }
    }

    if (problems.length) throw new EditProblems(problems);
    if (Object.keys(after).length === 0) {
      throw new ToolInputError(
        'No hay cambios: la publicación ya tiene esos valores.',
      );
    }

    const plan: EditPlan = {
      preview_id: randomUUID(),
      item_id: item.id,
      created_at: new Date().toISOString(),
      before,
      after,
      item_body: Object.keys(body).length ? body : null,
      had_description: description !== null,
      siblings: siblings.map((s) => s.item_id),
    };
    await this.store.set(
      `listing-preview:${plan.preview_id}`,
      plan,
      PREVIEW_SECONDS,
    );
    return this.describePlan(plan, item, siblings);
  }

  /** A preview that puts back what an earlier edit replaced. */
  async previewRevert(editId: string) {
    const edit = await this.store.get<ListingEdit>(`listing-edit:${editId}`);
    if (!edit)
      throw new ToolInputError(
        'No encuentro esa edición (se guardan 180 días).',
      );
    const item = await readListing(this.meli, edit.item_id);
    const siblings = await siblingsOf(this.meli, item);
    const touchesItem =
      edit.before.title || edit.before.attributes || edit.before.pictures;
    const reason = touchesItem ? editability(item, siblings) : null;

    const before: ListingSnapshot = {};
    const after: ListingSnapshot = {};
    const body: Record<string, unknown> = {};
    const notes: string[] = [];
    const problems: string[] = [];

    if (edit.before.title) {
      if (reason?.title) problems.push(reason.title);
      before.title = { field: titleField(item), value: currentTitle(item) };
      after.title = edit.before.title;
      body[edit.before.title.field] = edit.before.title.value;
    }
    if (edit.before.description !== undefined) {
      if (edit.before.description === null) {
        notes.push(
          'Antes no tenía descripción: Mercado Libre no deja borrarla, así que queda la actual.',
        );
      } else {
        before.description = await readDescription(this.meli, item.id);
        after.description = edit.before.description;
      }
    }
    if (edit.before.attributes) {
      if (reason?.attributes) problems.push(reason.attributes);
      const current = new Map(item.attributes.map((a) => [a.id, a]));
      before.attributes = Object.fromEntries(
        Object.keys(edit.before.attributes).map((id) => {
          const a = current.get(id);
          return [
            id,
            a ? { value_id: a.value_id, value_name: a.value_name } : null,
          ];
        }),
      );
      after.attributes = edit.before.attributes;
      body.attributes = restoreAttributesBody(edit.before.attributes);
    }
    if (edit.before.pictures) {
      if (reason?.pictures) problems.push(reason.pictures);
      before.pictures = item.pictures.map((p) => p.id);
      after.pictures = edit.before.pictures;
      body.pictures = picturesBody(edit.before.pictures);
    }
    if (problems.length) throw new EditProblems(problems);

    const plan: EditPlan = {
      preview_id: randomUUID(),
      item_id: item.id,
      created_at: new Date().toISOString(),
      reverts: edit.edit_id,
      before,
      after,
      item_body: Object.keys(body).length ? body : null,
      had_description:
        before.description !== null && before.description !== undefined,
      siblings: siblings.map((s) => s.item_id),
    };
    if (!plan.item_body && plan.after.description === undefined) {
      throw new ToolInputError(
        `No queda nada para revertir. ${notes.join(' ')}`.trim(),
      );
    }
    await this.store.set(
      `listing-preview:${plan.preview_id}`,
      plan,
      PREVIEW_SECONDS,
    );
    return {
      ...this.describePlan(plan, item, siblings),
      reverts: edit.edit_id,
      notes: notes.length ? notes : undefined,
    };
  }

  async confirm(previewId: string): Promise<Record<string, unknown>> {
    const plan = await this.store.take<EditPlan>(
      `listing-preview:${previewId}`,
    );
    if (!plan) {
      throw new ToolInputError(
        'Esa previsualización venció (dura 1 hora) o ya se usó: armá una nueva.',
      );
    }
    const item = await readListing(this.meli, plan.item_id);
    const current = await this.snapshot(item, plan.before);
    const moved = changedParts(plan.before, current);
    if (moved.length) {
      throw new ToolInputError(
        `La publicación cambió desde la previsualización (${moved.join(', ')}). Armá una nueva para no pisar ese cambio.`,
      );
    }

    const errors: string[] = [];
    if (plan.item_body) {
      // If this fails nothing was changed: the error goes straight back.
      await this.http.put(`/items/${plan.item_id}`, plan.item_body);
    }
    if (
      plan.after.description !== undefined &&
      plan.after.description !== null
    ) {
      try {
        const body = { plain_text: plan.after.description };
        if (plan.had_description) {
          await this.http.put(`/items/${plan.item_id}/description`, body, {
            params: { api_version: 2 },
          });
        } else {
          await this.http.post(
            `/items/${plan.item_id}/description`,
            body,
            undefined,
            { retryable: false },
          );
        }
      } catch (error) {
        if (!(error instanceof MeliApiException) || !plan.item_body)
          throw error;
        errors.push(`La descripción no se cambió: ${describeMeliError(error)}`);
      }
    }

    const fresh = await readListing(this.meli, plan.item_id);
    const result = await this.snapshot(fresh, plan.after);
    const notApplied = this.notApplied(plan, result, errors.length > 0);

    const edit: ListingEdit = {
      edit_id: randomUUID(),
      item_id: plan.item_id,
      at: new Date().toISOString(),
      reverts: plan.reverts,
      before: plan.before,
      after: result,
      not_applied: notApplied,
      errors,
      siblings: plan.siblings,
    };
    await this.store.set(
      `listing-edit:${edit.edit_id}`,
      edit,
      EDIT_KEEP_SECONDS,
    );
    await this.store.push('listing-edits', edit.edit_id, HISTORY_MAX);
    await this.store.push(
      `listing-edits:${plan.item_id}`,
      edit.edit_id,
      ITEM_HISTORY_MAX,
    );

    const newPictures = (plan.after.pictures ?? []).filter(isUrl).length;
    return {
      edit_id: edit.edit_id,
      item_id: plan.item_id,
      status:
        notApplied.length || errors.length
          ? 'aplicado_con_diferencias'
          : 'aplicado',
      changed: this.describeSnapshots(plan.before, result),
      not_applied: notApplied.length ? notApplied : undefined,
      errors: errors.length ? errors : undefined,
      notes: [
        plan.siblings.length &&
        (plan.after.title || plan.after.attributes || plan.after.pictures)
          ? `Mercado Libre copia título, atributos y fotos a ${plan.siblings.join(', ')} en unos minutos.`
          : null,
        newPictures
          ? `Mercado Libre descarga ${newPictures === 1 ? 'la foto nueva' : `las ${newPictures} fotos nuevas`} desde la URL; puede tardar unos minutos y la publicación puede quedar pausada mientras tanto.`
          : null,
        `Para deshacerlo: preview_listing_revert con edit_id ${edit.edit_id}.`,
      ].filter(Boolean),
    };
  }

  async history(itemId?: string, limit = 20) {
    const ids = await this.store.range(
      itemId ? `listing-edits:${itemId}` : 'listing-edits',
      limit,
    );
    const edits = await Promise.all(
      ids.map((id) => this.store.get<ListingEdit>(`listing-edit:${id}`)),
    );
    return {
      edits: edits
        .filter((edit): edit is ListingEdit => edit !== null)
        .map((edit) => ({
          edit_id: edit.edit_id,
          item_id: edit.item_id,
          at: edit.at,
          reverts: edit.reverts,
          parts: Object.keys(edit.before),
          not_applied: edit.not_applied.length ? edit.not_applied : undefined,
          errors: edit.errors.length ? edit.errors : undefined,
        })),
    };
  }

  /** The current value of the parts present in `shape`. */
  private async snapshot(
    item: MeliListing,
    shape: ListingSnapshot,
  ): Promise<ListingSnapshot> {
    const snapshot: ListingSnapshot = {};
    if (shape.title)
      snapshot.title = { field: titleField(item), value: currentTitle(item) };
    if (shape.description !== undefined)
      snapshot.description = await readDescription(this.meli, item.id);
    if (shape.attributes) {
      const byId = new Map(item.attributes.map((a) => [a.id, a]));
      snapshot.attributes = Object.fromEntries(
        Object.keys(shape.attributes).map((id) => {
          const a = byId.get(id);
          return [
            id,
            a ? { value_id: a.value_id, value_name: a.value_name } : null,
          ];
        }),
      );
    }
    if (shape.pictures) snapshot.pictures = item.pictures.map((p) => p.id);
    return snapshot;
  }

  private notApplied(
    plan: EditPlan,
    result: ListingSnapshot,
    descriptionFailed: boolean,
  ): string[] {
    const parts: string[] = [];
    if (plan.after.title && result.title?.value !== plan.after.title.value) {
      parts.push(`título: quedó "${result.title?.value}"`);
    }
    if (
      !descriptionFailed &&
      plan.after.description != null &&
      (result.description ?? '') !== plan.after.description
    ) {
      parts.push('descripción: Mercado Libre guardó un texto distinto');
    }
    for (const [id, value] of Object.entries(plan.after.attributes ?? {})) {
      const got = result.attributes?.[id];
      if (!sameAttributeValue(value, got)) {
        parts.push(`atributo ${id}: quedó ${displayAttribute(got)}`);
      }
    }
    if (plan.after.pictures) {
      const expectedIds = plan.after.pictures.filter((p) => !isUrl(p));
      const got = result.pictures ?? [];
      const keptInOrder = got.filter((id) => expectedIds.includes(id));
      if (
        got.length !== plan.after.pictures.length ||
        keptInOrder.join(',') !== expectedIds.join(',')
      ) {
        parts.push(
          `fotos: quedaron ${got.length} (se esperaban ${plan.after.pictures.length}); si había URLs nuevas, puede que Mercado Libre todavía las esté descargando`,
        );
      }
    }
    return parts;
  }

  private describeSnapshots(before: ListingSnapshot, after: ListingSnapshot) {
    const view: Record<string, unknown> = {};
    if (before.title || after.title) {
      view.title = {
        field: (after.title ?? before.title)?.field,
        before: before.title?.value,
        after: after.title?.value,
      };
    }
    if (before.description !== undefined || after.description !== undefined) {
      view.description = {
        before: excerpt(before.description),
        after: excerpt(after.description),
      };
    }
    const ids = new Set([
      ...Object.keys(before.attributes ?? {}),
      ...Object.keys(after.attributes ?? {}),
    ]);
    if (ids.size) {
      view.attributes = [...ids].map((id) => ({
        id,
        before: displayAttribute(before.attributes?.[id]),
        after: displayAttribute(after.attributes?.[id]),
      }));
    }
    if (before.pictures || after.pictures) {
      const old = new Set(before.pictures ?? []);
      view.pictures = {
        before: before.pictures,
        after: (after.pictures ?? []).map((entry, index) => ({
          position: index + 1,
          picture: entry,
          new: !old.has(entry),
        })),
        removed: (before.pictures ?? []).filter(
          (id) => !(after.pictures ?? []).includes(id),
        ),
      };
    }
    return view;
  }

  private describePlan(plan: EditPlan, item: MeliListing, siblings: Sibling[]) {
    const warnings: string[] = [];
    const sharedParts =
      plan.after.title || plan.after.attributes || plan.after.pictures;
    if (sharedParts && siblings.length) {
      warnings.push(
        `Título, atributos y fotos se copian a las otras publicaciones del mismo producto: ${siblings.map((s) => s.item_id).join(', ')}.`,
      );
    }
    if ((plan.after.pictures ?? []).some(isUrl)) {
      warnings.push(
        'Las fotos nuevas las descarga Mercado Libre desde la URL: tiene que ser pública, JPG o PNG, de al menos 500x500. Mientras las descarga la publicación puede quedar pausada.',
      );
    }
    if (plan.after.title?.field === 'family_name') {
      warnings.push(
        'Se cambia family_name: Mercado Libre arma el título visible con ese texto y atributos como el color.',
      );
    }
    return {
      preview_id: plan.preview_id,
      item_id: item.id,
      title: item.title,
      changes: this.describeSnapshots(plan.before, plan.after),
      warnings: warnings.length ? warnings : undefined,
      next: `Mostrale estos cambios al usuario. Si confirma, confirm_listing_edit con preview_id ${plan.preview_id} (vence en 1 hora).`,
    };
  }
}

export type { AttributeValue };
