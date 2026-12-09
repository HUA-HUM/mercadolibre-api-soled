import { Inject, Injectable } from '@nestjs/common';
import type { IMeliItemPricesRepository } from 'src/core/adapters/repositories/mercadolibre/prices/IMeliItemPricesRepository';
import { MeliItemPrice } from 'src/core/entitis/mercadolibre/prices/MeliItemPrice';
import {
  PriceChangeInputError,
  PriceChangePlan,
  PriceChangePlanItem,
  PriceChangeRejection,
  PriceChangeRequest,
} from 'src/core/entitis/mercadolibre/prices/PriceChange';

export const MAX_ITEMS_PER_BATCH = 500;
const SKU_LOOKUP_CONCURRENCY = 4;
const MLA_PATTERN = /^MLA\d+$/;

interface Target {
  ref: string;
  meliItemIds: string[];
  isSku: boolean;
  finalPrice?: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

function normalizeMla(raw: string): string | null {
  const mla = raw.trim().toUpperCase().replace(/-/g, '');
  return MLA_PATTERN.test(mla) ? mla : null;
}

@Injectable()
export class PriceChangePlanService {
  constructor(
    @Inject('IMeliItemPricesRepository')
    private readonly repo: IMeliItemPricesRepository,
  ) {}

  /** Current prices for these MLAs/SKUs, plus the refs that matched nothing. */
  async lookup(refs: {
    meli_item_ids: string[];
    skus: string[];
  }): Promise<{ items: MeliItemPrice[]; not_found: string[] }> {
    const notFound: string[] = [];
    const ids = new Set<string>();

    for (const raw of refs.meli_item_ids) {
      const mla = normalizeMla(raw);
      if (mla) ids.add(mla);
      else notFound.push(raw);
    }

    const skuIds = await this.resolveSkus(refs.skus);
    for (const [sku, skuItemIds] of skuIds) {
      if (skuItemIds.length === 0) notFound.push(sku);
      skuItemIds.forEach((id) => ids.add(id));
    }

    const items = await this.repo.getByIds([...ids]);
    const found = new Set(items.map((item) => item.meli_item_id));
    for (const raw of refs.meli_item_ids) {
      const mla = normalizeMla(raw);
      if (mla && !found.has(mla)) notFound.push(raw);
    }

    return { items, not_found: notFound };
  }

  /**
   * Works out the exact final price of every listing, reading current prices
   * from ML now. Changes nothing: the same plan is what gets queued.
   */
  async plan(request: PriceChangeRequest): Promise<PriceChangePlan> {
    const targets = this.buildTargets(request);
    const rejected: PriceChangeRejection[] = [];

    const skuIds = await this.resolveSkus(
      targets.filter((target) => target.isSku).map((target) => target.ref),
    );
    for (const target of targets) {
      if (target.isSku) target.meliItemIds = skuIds.get(target.ref) ?? [];
    }

    const allIds = [
      ...new Set(targets.flatMap((target) => target.meliItemIds)),
    ];
    const byId = new Map(
      (await this.repo.getByIds(allIds)).map((item) => [
        item.meli_item_id,
        item,
      ]),
    );

    const percent = request.mode === 'percent' ? request.percent : 0;
    const planned = new Map<string, PriceChangePlanItem>();
    const conflicted = new Set<string>();

    for (const target of targets) {
      const items = this.itemsForTarget(target, byId, rejected);
      if (!items) continue;

      for (const item of items) {
        const current = item.price as number;
        const newPrice =
          target.finalPrice !== undefined
            ? round2(target.finalPrice)
            : Math.round(current * (1 + percent / 100));

        if (newPrice <= 0) {
          rejected.push({
            ref: item.meli_item_id,
            reason: `el precio nuevo daría ${newPrice}`,
          });
          continue;
        }

        const previous = planned.get(item.meli_item_id);
        if (previous && previous.new_price !== newPrice) {
          conflicted.add(item.meli_item_id);
          continue;
        }

        planned.set(item.meli_item_id, {
          meli_item_id: item.meli_item_id,
          sku: item.sku,
          title: item.title,
          listing_type_id: item.listing_type_id,
          status: item.status,
          current_price: current,
          new_price: newPrice,
          change_pct: round2(((newPrice - current) / current) * 100),
        });
      }
    }

    for (const mla of conflicted) {
      planned.delete(mla);
      rejected.push({
        ref: mla,
        reason: 'se pidió más de una vez con precios distintos',
      });
    }

    const items: PriceChangePlanItem[] = [];
    const unchanged: string[] = [];
    for (const item of planned.values()) {
      if (item.new_price === item.current_price)
        unchanged.push(item.meli_item_id);
      else items.push(item);
    }

    if (items.length > MAX_ITEMS_PER_BATCH) {
      throw new PriceChangeInputError(
        `Son ${items.length} publicaciones y el máximo por lote es ${MAX_ITEMS_PER_BATCH}: dividí el pedido.`,
      );
    }

    return { items, unchanged, rejected };
  }

  private buildTargets(request: PriceChangeRequest): Target[] {
    const targets: Target[] = [];

    if (request.mode === 'final') {
      for (const entry of request.prices) {
        const hasMla = Boolean(entry.meli_item_id?.trim());
        const hasSku = Boolean(entry.sku?.trim());
        if (hasMla === hasSku) {
          throw new PriceChangeInputError(
            'Cada precio va con "mla" o con "sku", uno solo de los dos.',
          );
        }
        if (hasSku) {
          targets.push({
            ref: entry.sku!.trim(),
            meliItemIds: [],
            isSku: true,
            finalPrice: entry.price,
          });
        } else {
          targets.push(this.mlaTarget(entry.meli_item_id!, entry.price));
        }
      }
    } else {
      for (const raw of request.meli_item_ids) {
        targets.push(this.mlaTarget(raw));
      }
      for (const sku of request.skus) {
        targets.push({ ref: sku.trim(), meliItemIds: [], isSku: true });
      }
    }

    if (targets.length === 0) {
      throw new PriceChangeInputError(
        'No vino ningún MLA ni SKU para cambiar.',
      );
    }
    if (targets.length > MAX_ITEMS_PER_BATCH) {
      throw new PriceChangeInputError(
        `Vinieron ${targets.length} MLA/SKU y el máximo por lote es ${MAX_ITEMS_PER_BATCH}.`,
      );
    }
    return targets;
  }

  private mlaTarget(raw: string, finalPrice?: number): Target {
    const mla = normalizeMla(raw);
    // An invalid id stays as its own ref and gets rejected as "not found".
    return {
      ref: raw.trim(),
      meliItemIds: mla ? [mla] : [],
      isSku: false,
      finalPrice,
    };
  }

  /** The listings a target touches, or null (with the reason recorded) if none. */
  private itemsForTarget(
    target: Target,
    byId: Map<string, MeliItemPrice>,
    rejected: PriceChangeRejection[],
  ): MeliItemPrice[] | null {
    const reject = (reason: string) => {
      rejected.push({ ref: target.ref, reason });
      return null;
    };

    const found = target.meliItemIds
      .map((id) => byId.get(id))
      .filter((item): item is MeliItemPrice => Boolean(item));

    if (!target.isSku) {
      const item = found[0];
      if (!item) return reject('no existe o no es de la cuenta');
      if (item.status === 'closed')
        return reject('la publicación está cerrada');
      if (item.price === null) return reject('ML no devuelve su precio');
      return [item];
    }

    const open = found.filter(
      (item) => item.status !== 'closed' && item.price !== null,
    );
    if (open.length === 0) {
      return reject('el SKU no tiene publicaciones activas ni pausadas');
    }

    const distinctPrices = new Set(open.map((item) => item.price));
    if (target.finalPrice !== undefined && distinctPrices.size > 1) {
      const detail = open
        .map((item) => `${item.meli_item_id}: ${item.price}`)
        .join(', ');
      return reject(
        `sus publicaciones tienen precios distintos (${detail}); indicá el precio por MLA`,
      );
    }
    return open;
  }

  private async resolveSkus(skus: string[]): Promise<Map<string, string[]>> {
    const unique = [...new Set(skus.map((sku) => sku.trim()).filter(Boolean))];
    const resolved = new Map<string, string[]>();
    for (
      let index = 0;
      index < unique.length;
      index += SKU_LOOKUP_CONCURRENCY
    ) {
      const chunk = unique.slice(index, index + SKU_LOOKUP_CONCURRENCY);
      const results = await Promise.all(
        chunk.map((sku) => this.repo.findIdsBySku(sku)),
      );
      chunk.forEach((sku, position) => resolved.set(sku, results[position]));
    }
    return resolved;
  }
}
