import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { MeliReadService } from 'src/app/services/mcp/MeliReadService';
import { MAX_ROWS, READ_ONLY, runTool } from './toolKit';

const CLAIMS_PAGE = 50;
const MAX_CLAIMS_SCANNED = 500;

type Question = {
  id: number;
  item_id: string;
  text: string;
  status: string;
  date_created: string;
};
type Player = {
  role: string;
  type?: string;
  available_actions?: {
    action: string;
    due_date?: string;
    mandatory?: boolean;
  }[];
};
type Claim = {
  id: number;
  type: string;
  stage: string;
  status: string;
  reason_id?: string;
  resource?: string;
  resource_id?: number;
  date_created: string;
  last_updated?: string;
  players?: Player[];
};

export function registerPostSaleReadTools(
  server: McpServer,
  meli: MeliReadService,
): void {
  server.registerTool(
    'get_pending_questions',
    {
      title: 'Preguntas pendientes',
      description: `Preguntas de compradores sin responder: el total y las más recientes (question_id, item_id, texto, fecha). Hasta ${MAX_ROWS}. Ejemplos: "qué preguntas tengo sin responder".`,
      inputSchema: { limit: z.number().int().min(1).max(MAX_ROWS).optional() },
      annotations: READ_ONLY,
    },
    ({ limit }) =>
      runTool('get_pending_questions', async () => {
        const data = await meli.get<{ total: number; questions: Question[] }>(
          '/questions/search',
          {
            seller_id: meli.sellerId,
            status: 'UNANSWERED',
            api_version: 4,
            sort_fields: 'date_created',
            sort_types: 'DESC',
            limit: limit ?? 20,
          },
        );
        return {
          total: data.total,
          questions: data.questions.map((q) => ({
            question_id: q.id,
            item_id: q.item_id,
            text: q.text,
            status: q.status,
            date: q.date_created,
          })),
        };
      }),
  );

  server.registerTool(
    'get_open_claims',
    {
      title: 'Reclamos, mediaciones y devoluciones',
      description: `Reclamos, mediaciones y devoluciones abiertos, con las acciones que puede tomar el vendedor en cada uno. El resumen (total, por etapa, cuántos admiten una acción) recorre hasta ${MAX_CLAIMS_SCANNED}; claims trae solo "limit". Usala ANTES que ml_api_request para cualquier pregunta sobre reclamos.`,
      inputSchema: { limit: z.number().int().min(1).max(MAX_ROWS).optional() },
      annotations: READ_ONLY,
    },
    ({ limit }) =>
      runTool('get_open_claims', async () => {
        const claims: Claim[] = [];
        let total = 0;
        for (
          let offset = 0;
          offset < MAX_CLAIMS_SCANNED;
          offset += CLAIMS_PAGE
        ) {
          const page = await meli.get<{
            data: Claim[];
            paging: { total: number };
          }>('/post-purchase/v1/claims/search', {
            status: 'opened',
            offset,
            limit: CLAIMS_PAGE,
          });
          total = page.paging.total;
          claims.push(...page.data);
          if (claims.length >= total || page.data.length === 0) break;
        }
        const sellerActions = (claim: Claim) =>
          (claim.players ?? []).find(
            (p) => p.role === 'respondent' && p.type === 'seller',
          )?.available_actions ?? [];
        const byStage: Record<string, number> = {};
        for (const claim of claims)
          byStage[claim.stage] = (byStage[claim.stage] ?? 0) + 1;
        return {
          summary: {
            total,
            scanned: claims.length,
            by_stage: byStage,
            can_act: claims.filter((claim) => sellerActions(claim).length > 0)
              .length,
          },
          claims: claims.slice(0, limit ?? 20).map((claim) => ({
            claim_id: claim.id,
            type: claim.type,
            stage: claim.stage,
            status: claim.status,
            reason_id: claim.reason_id,
            resource: claim.resource,
            resource_id: claim.resource_id,
            created: claim.date_created,
            last_updated: claim.last_updated,
            seller_actions: sellerActions(claim),
          })),
        };
      }),
  );
}
