import {
  ArgumentsHost,
  Body,
  Catch,
  Controller,
  ExceptionFilter,
  Get,
  HttpCode,
  NotFoundException,
  Post,
  Query,
  Res,
  UseFilters,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import type { Response } from 'express';
import {
  InvalidAuthorizationError,
  MCP_SCOPE,
  McpOAuthError,
  McpOAuthService,
} from 'src/app/services/mcp-oauth/McpOAuthService';
import { LOGIN_PAGE_CSP, loginPage, messagePage } from './loginPage';

type Fields = Record<string, unknown>;

function sendPage(res: Response, status: number, html: string): void {
  res
    .status(status)
    .set({
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': LOGIN_PAGE_CSP,
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    })
    .send(html);
}

@Catch(McpOAuthError, InvalidAuthorizationError)
export class McpOAuthExceptionFilter implements ExceptionFilter {
  catch(
    error: McpOAuthError | InvalidAuthorizationError,
    host: ArgumentsHost,
  ): void {
    const res = host.switchToHttp().getResponse<Response>();
    if (error instanceof InvalidAuthorizationError) {
      sendPage(res, 400, messagePage(error.message));
      return;
    }
    res
      .status(error.status)
      .set('Cache-Control', 'no-store')
      .json({ error: error.error, error_description: error.message });
  }
}

/** What Claude reads to find out how to log in (RFC 9728 and RFC 8414). */
@ApiExcludeController()
@Controller('.well-known')
export class McpOAuthMetadataController {
  constructor(private readonly oauth: McpOAuthService) {}

  @Get(['oauth-protected-resource', 'oauth-protected-resource/mcp'])
  protectedResource() {
    const { issuer, resource } = this.requireConfig();
    return {
      resource,
      authorization_servers: [issuer],
      scopes_supported: [MCP_SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'Soled · Precios de Mercado Libre',
    };
  }

  @Get('oauth-authorization-server')
  authorizationServer() {
    const { issuer } = this.requireConfig();
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      scopes_supported: [MCP_SCOPE],
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    };
  }

  private requireConfig() {
    if (!this.oauth.config) throw new NotFoundException();
    return this.oauth.config;
  }
}

@ApiExcludeController()
@UseFilters(McpOAuthExceptionFilter)
@Controller('oauth')
export class McpOAuthController {
  constructor(private readonly oauth: McpOAuthService) {}

  @Post('register')
  @HttpCode(201)
  register(@Body() body: Fields = {}) {
    if (!this.oauth.config) throw new NotFoundException();
    return this.oauth.register(body);
  }

  @Get('authorize')
  async authorize(@Query() query: Fields, @Res() res: Response): Promise<void> {
    const result = await this.oauth.start(query);
    if (result.kind === 'redirect') res.redirect(result.url);
    else sendPage(res, 200, loginPage(result.request));
  }

  @Post('authorize')
  async login(@Body() body: Fields = {}, @Res() res: Response): Promise<void> {
    const result = await this.oauth.login(body);
    switch (result.kind) {
      case 'redirect':
        res.set('Cache-Control', 'no-store').redirect(303, result.url);
        return;
      case 'locked':
        sendPage(
          res,
          429,
          loginPage(
            result.request,
            'Hubo demasiados intentos. Esperá 15 minutos y probá de nuevo.',
          ),
        );
        return;
      case 'wrong_password':
        sendPage(
          res,
          401,
          loginPage(result.request, 'La clave no es correcta.'),
        );
    }
  }

  @Post('token')
  @HttpCode(200)
  async token(
    @Body() body: Fields = {},
    @Res({ passthrough: true }) res: Response,
  ) {
    res.set('Cache-Control', 'no-store');
    return this.oauth.exchange(body);
  }
}
