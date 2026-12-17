import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Logger } from '@nestjs/common';
import type { McpAccess } from 'src/app/services/mcp-oauth/mcpOAuthConfig';
import { ReportFailedError } from 'src/app/services/mcp/reports/McpReportsService';
import {
  MeliApiException,
  redactSecrets,
} from 'src/core/drivers/repositories/mercadolibre/http/error/MeliApiException';
import { PriceChangeInputError } from 'src/core/entitis/mercadolibre/prices/PriceChange';

/** One per HTTP request: who is calling. */
export interface ToolContext {
  access: McpAccess;
}

/** Thrown for input Claude can fix; its message is shown as is. */
export class ToolInputError extends Error {}

/** Rows per page in any tool answer: keeps answers short and fast. */
export const MAX_ROWS = 50;

export const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

/** Changes something real in Mercado Libre. */
export const WRITE = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
} as const;

const logger = new Logger('McpTools');

interface MeliErrorBody {
  status?: number;
  code?: string;
  message?: string;
  cause?: { type?: string; message?: string; code?: string }[];
}

/** A Mercado Libre rejection, in words Claude can relay to the person. */
export function describeMeliError(error: MeliApiException): string {
  const body = error.getResponse() as MeliErrorBody;
  if (body.code === 'PA_UNAUTHORIZED_RESULT_FROM_POLICIES') {
    return 'Mercado Libre no le da permiso a esta integración para esta consulta: hay que habilitar ese permiso en la app de Mercado Libre de Soled (DevCenter) y volver a autorizarla.';
  }
  const causes = (body.cause ?? [])
    .filter((cause) => cause.type !== 'warning')
    .map((cause) => cause.message ?? cause.code)
    .filter(Boolean);
  const detail = causes.length ? ` Detalle: ${causes.join(' · ')}` : '';
  const message = (body.message ?? body.code ?? 'sin detalle').replace(
    /\.+$/,
    '',
  );
  return `Mercado Libre respondió ${body.status ?? error.getStatus()}: ${message}.${detail}`;
}

export async function runTool(
  tool: string,
  handler: () => Promise<unknown>,
): Promise<CallToolResult> {
  try {
    const data = await handler();
    return { content: [{ type: 'text', text: JSON.stringify(data) }] };
  } catch (error) {
    let message: string;
    if (
      error instanceof ToolInputError ||
      error instanceof PriceChangeInputError
    ) {
      message = error.message;
    } else if (error instanceof MeliApiException) {
      message = describeMeliError(error);
    } else if (error instanceof ReportFailedError) {
      // The reason is the message the job failed with, possibly from ML.
      message = `El reporte falló (${redactSecrets(error.message).replace(/\.$/, '')}). Probá de nuevo en unos minutos.`;
    } else {
      logger.error(`${tool}: ${(error as Error)?.message ?? String(error)}`);
      message =
        'Falló la consulta a Mercado Libre. Probá de nuevo en unos minutos.';
    }
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}

/**
 * Tools that change something are registered only for write access, so
 * someone logged in with the read-only password never sees them.
 */
export function canWrite(context: ToolContext): boolean {
  return context.access === 'write';
}

export function requireIds(ids: string[] | undefined, max: number): string[] {
  const unique = [...new Set((ids ?? []).map((id) => normalizeItemId(id)))];
  if (unique.length === 0) {
    throw new ToolInputError('Mandá al menos un MLA.');
  }
  if (unique.length > max) {
    throw new ToolInputError(`Hasta ${max} MLA por consulta.`);
  }
  return unique;
}

const ITEM_ID = /^ML[A-Z]\d+$/;

export function normalizeItemId(raw: string): string {
  const id = raw.trim().toUpperCase().replace(/-/g, '');
  if (!ITEM_ID.test(id)) {
    throw new ToolInputError(`"${raw}" no es un número de publicación (MLA…).`);
  }
  return id;
}
