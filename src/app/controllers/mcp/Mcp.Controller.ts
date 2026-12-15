import {
  Controller,
  Delete,
  Get,
  HttpStatus,
  Logger,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { McpOAuthService } from 'src/app/services/mcp-oauth/McpOAuthService';
import { PriceChangePlanService } from 'src/app/services/prices/PriceChangePlanService';
import { PriceChangeQueueService } from 'src/app/services/prices/PriceChangeQueueService';
import { createMcpServer } from './createMcpServer';

function rpcError(code: number, message: string) {
  return { jsonrpc: '2.0', error: { code, message }, id: null };
}

/** Constant-time check of `Authorization: Bearer <MCP_TOKEN>`; no token configured means nobody gets in. */
export function isAuthorized(
  header: string | undefined,
  token: string | undefined,
): boolean {
  if (!token || !header?.startsWith('Bearer ')) return false;
  const given = Buffer.from(header.slice('Bearer '.length).trim());
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * MCP server for Claude (Streamable HTTP, stateless: one server per request).
 * Accepts an OAuth access token (Claude connectors) or the fixed MCP_TOKEN
 * (Claude Code with a header), never x-internal-api-key: these tools change
 * prices and should be revocable on their own.
 */
@ApiExcludeController()
@Controller('mcp')
export class McpController {
  private readonly logger = new Logger(McpController.name);

  constructor(
    private readonly planService: PriceChangePlanService,
    private readonly queueService: PriceChangeQueueService,
    private readonly oauth: McpOAuthService,
  ) {}

  @Post()
  async handle(@Req() req: Request, @Res() res: Response): Promise<void> {
    if (!(await this.hasAccess(req.headers.authorization))) {
      // resource_metadata is how Claude finds where to log in (RFC 9728).
      const challenge = this.oauth.config
        ? `Bearer resource_metadata="${this.oauth.config.issuer}/.well-known/oauth-protected-resource/mcp"`
        : 'Bearer realm="mercadolibre-api-mcp"';
      res
        .status(HttpStatus.UNAUTHORIZED)
        .set('WWW-Authenticate', challenge)
        .json(rpcError(-32001, 'Falta el acceso al MCP o venció.'));
      return;
    }

    const server = createMcpServer({
      planService: this.planService,
      queueService: this.queueService,
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      this.logger.error(`MCP: ${(error as Error)?.message ?? String(error)}`);
      if (!res.headersSent) {
        res
          .status(HttpStatus.INTERNAL_SERVER_ERROR)
          .json(rpcError(-32603, 'Error interno'));
      }
    }
  }

  private async hasAccess(header: string | undefined): Promise<boolean> {
    if (isAuthorized(header, process.env.MCP_TOKEN)) return true;
    return header?.startsWith('Bearer ')
      ? this.oauth.isValidAccessToken(header.slice('Bearer '.length).trim())
      : false;
  }

  // Stateless server: no SSE stream to open and no session to close.
  @Get()
  get(@Res() res: Response): void {
    res
      .status(HttpStatus.METHOD_NOT_ALLOWED)
      .json(rpcError(-32000, 'Method not allowed.'));
  }

  @Delete()
  remove(@Res() res: Response): void {
    res
      .status(HttpStatus.METHOD_NOT_ALLOWED)
      .json(rpcError(-32000, 'Method not allowed.'));
  }
}
