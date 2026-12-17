import { Inject, Injectable } from '@nestjs/common';
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import type { IMcpOAuthStore } from './McpOAuthStore';
import {
  derivePasswordKey,
  type McpAccess,
  type McpOAuthConfig,
} from './mcpOAuthConfig';

export const MCP_SCOPE = 'mcp';
const ACCESS_SECONDS = 60 * 60;
const REFRESH_SECONDS = 30 * 24 * 60 * 60;
const CLIENT_SECONDS = 90 * 24 * 60 * 60;
const REQUEST_SECONDS = 10 * 60;
const CODE_SECONDS = 5 * 60;
const MAX_REDIRECT_URIS = 5;
const MAX_LOGINS = 20;
const LOGINS_SECONDS = 15 * 60;
const MAX_REGISTRATIONS = 100;
const REGISTRATIONS_SECONDS = 60 * 60;

const CLAUDE_REDIRECT_URIS = [
  'https://claude.ai/api/mcp/auth_callback',
  'https://claude.com/api/mcp/auth_callback',
];
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

interface Client {
  clientId: string;
  clientName: string;
  redirectUris: string[];
}

export interface AuthorizationRequest {
  requestId: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
}

interface Code extends AuthorizationRequest {
  access: McpAccess;
  passwordKey: string;
}

interface Grant {
  clientId: string;
  access: McpAccess;
  passwordKey: string;
}

interface RefreshGrant extends Grant {
  accessHash: string;
}

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** An error in the shape OAuth defines: { error, error_description }. */
export class McpOAuthError extends Error {
  constructor(
    readonly error: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
  }
}

/** The authorization request can't be sent back to Claude: show the message. */
export class InvalidAuthorizationError extends Error {}

export type LoginResult =
  | { kind: 'redirect'; url: string }
  | { kind: 'wrong_password'; request: AuthorizationRequest }
  | { kind: 'locked'; request: AuthorizationRequest };

type Fields = Record<string, unknown>;

const hash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
const newToken = (prefix: string) =>
  `${prefix}${randomBytes(32).toString('base64url')}`;

function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

function text(fields: Fields, name: string): string | undefined {
  const value = fields[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

function asLoopback(uri: string): URL | null {
  if (!URL.canParse(uri)) return null;
  const url = new URL(uri);
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
    ? url
    : null;
}

/** Claude Code listens on a random local port, so there only the port may differ (RFC 8252). */
function matchesRegistered(requested: string, registered: string[]): boolean {
  if (registered.includes(requested)) return true;
  const url = asLoopback(requested);
  return (
    url !== null &&
    registered.some((candidate) => {
      const other = asLoopback(candidate);
      return (
        other !== null &&
        other.hostname === url.hostname &&
        other.pathname === url.pathname
      );
    })
  );
}

function withParams(
  base: string,
  params: Record<string, string | undefined>,
): string {
  const url = new URL(base);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) url.searchParams.set(key, value);
  }
  return url.toString();
}

/**
 * Minimal OAuth 2.1 server so the MCP can be added as a connector in Claude:
 * dynamic registration, authorization code with PKCE and rotating refresh
 * tokens. There are no users: MCP_LOGIN_PASSWORD gives full access and
 * MCP_READ_PASSWORD, if set, read-only access.
 */
@Injectable()
export class McpOAuthService {
  constructor(
    @Inject('McpOAuthConfig') readonly config: McpOAuthConfig | null,
    @Inject('IMcpOAuthStore') private readonly store: IMcpOAuthStore,
  ) {}

  async register(body: Fields) {
    const uris = body.redirect_uris;
    if (
      !Array.isArray(uris) ||
      uris.length === 0 ||
      uris.length > MAX_REDIRECT_URIS ||
      !uris.every((uri): uri is string => typeof uri === 'string') ||
      !uris.every(
        (uri) => CLAUDE_REDIRECT_URIS.includes(uri) || asLoopback(uri) !== null,
      )
    ) {
      throw new McpOAuthError(
        'invalid_redirect_uri',
        'Solo se aceptan las direcciones de vuelta de Claude.',
      );
    }
    // Registration is open by design, so cap what it can write to Redis.
    const registrations = await this.store.increment(
      'registrations',
      REGISTRATIONS_SECONDS,
    );
    if (registrations > MAX_REGISTRATIONS) {
      throw new McpOAuthError(
        'temporarily_unavailable',
        'Demasiados registros. Probá de nuevo más tarde.',
        429,
      );
    }

    const client: Client = {
      clientId: randomUUID(),
      clientName: (text(body, 'client_name') ?? 'Claude').slice(0, 100),
      redirectUris: uris,
    };
    await this.store.set(`client:${client.clientId}`, client, CLIENT_SECONDS);
    return {
      client_id: client.clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.clientName,
      redirect_uris: client.redirectUris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  /** The request to show on the login page, or the URL to go back to Claude with an error. */
  async start(
    query: Fields,
  ): Promise<
    | { kind: 'login'; request: AuthorizationRequest }
    | { kind: 'redirect'; url: string }
  > {
    const config = this.requireConfig();
    const clientId = text(query, 'client_id');
    const client = clientId
      ? await this.store.get<Client>(`client:${clientId}`)
      : null;
    if (!client) {
      throw new InvalidAuthorizationError(
        'La app que pide acceso no está registrada. Volvé a conectar desde Claude.',
      );
    }
    const redirectUri = text(query, 'redirect_uri');
    if (!redirectUri || !matchesRegistered(redirectUri, client.redirectUris)) {
      throw new InvalidAuthorizationError(
        'La dirección de vuelta no coincide con la registrada.',
      );
    }

    const state = text(query, 'state');
    const back = (error: string, description: string) => ({
      kind: 'redirect' as const,
      url: withParams(redirectUri, {
        error,
        error_description: description,
        state,
        iss: config.issuer,
      }),
    });
    if (query.response_type !== 'code') {
      return back('unsupported_response_type', 'Solo response_type=code.');
    }
    const codeChallenge = text(query, 'code_challenge');
    if (!codeChallenge || query.code_challenge_method !== 'S256') {
      return back('invalid_request', 'Falta PKCE (code_challenge con S256).');
    }
    const resource = text(query, 'resource');
    if (resource && resource.replace(/\/+$/, '') !== config.resource) {
      return back('invalid_target', 'El recurso pedido no es este MCP.');
    }

    const request: AuthorizationRequest = {
      requestId: randomBytes(24).toString('base64url'),
      clientId: client.clientId,
      clientName: client.clientName,
      redirectUri,
      state,
      codeChallenge,
    };
    await this.store.set(
      `request:${request.requestId}`,
      request,
      REQUEST_SECONDS,
    );
    return { kind: 'login', request };
  }

  async login(body: Fields): Promise<LoginResult> {
    const config = this.requireConfig();
    const requestId = text(body, 'request_id');
    const key = `request:${requestId}`;
    const request = requestId
      ? await this.store.get<AuthorizationRequest>(key)
      : null;
    if (!request) {
      throw new InvalidAuthorizationError(
        'El pedido venció. Volvé a conectar desde Claude.',
      );
    }

    // One limit for everybody: per-IP limits are easy to dodge, and it only
    // blocks new logins, never the connections that already exist. Counted
    // before checking so parallel guesses can't slip past it.
    const attempts = await this.store.increment('logins', LOGINS_SECONDS);
    if (attempts > MAX_LOGINS) return { kind: 'locked', request };
    const passwordKey = derivePasswordKey(
      (text(body, 'password') ?? '').slice(0, 200),
    );
    const access = (['write', 'read'] as const).find((candidate) => {
      const key = config.keys[candidate];
      return key !== null && sameText(passwordKey, key);
    });
    if (!access) return { kind: 'wrong_password', request };

    if (!(await this.store.take(key))) {
      throw new InvalidAuthorizationError(
        'Este pedido ya se usó. Volvé a conectar desde Claude.',
      );
    }
    const code = newToken('mpc_');
    const stored: Code = { ...request, access, passwordKey };
    await this.store.set(`code:${hash(code)}`, stored, CODE_SECONDS);
    return {
      kind: 'redirect',
      url: withParams(request.redirectUri, {
        code,
        state: request.state,
        iss: config.issuer,
      }),
    };
  }

  async exchange(body: Fields): Promise<TokenResponse> {
    const clientId = text(body, 'client_id');
    const client = clientId
      ? await this.store.get<Client>(`client:${clientId}`)
      : null;
    if (!client) {
      throw new McpOAuthError('invalid_client', 'Cliente desconocido.', 401);
    }
    switch (body.grant_type) {
      case 'authorization_code':
        return this.fromCode(client, body);
      case 'refresh_token':
        return this.fromRefresh(client, body);
      default:
        throw new McpOAuthError(
          'unsupported_grant_type',
          'Solo authorization_code o refresh_token.',
        );
    }
  }

  /** What a token can do, or null if it's unknown, expired or its password changed. */
  async accessOf(token: string): Promise<McpAccess | null> {
    if (!token.startsWith('mpa_')) return null;
    const grant = await this.store.get<Grant>(`access:${hash(token)}`);
    return grant && this.isCurrent(grant) ? grant.access : null;
  }

  private isCurrent(grant: { access: McpAccess; passwordKey: string }) {
    return this.config?.keys[grant.access] === grant.passwordKey;
  }

  private async fromCode(client: Client, body: Fields): Promise<TokenResponse> {
    const code = text(body, 'code');
    const verifier = text(body, 'code_verifier');
    const stored =
      code && verifier
        ? await this.store.take<Code>(`code:${hash(code)}`)
        : null;
    if (
      !stored ||
      !verifier ||
      stored.clientId !== client.clientId ||
      stored.redirectUri !== text(body, 'redirect_uri') ||
      !this.isCurrent(stored) ||
      !sameText(
        createHash('sha256').update(verifier).digest('base64url'),
        stored.codeChallenge,
      )
    ) {
      throw new McpOAuthError(
        'invalid_grant',
        'El código no es válido, venció o ya se usó.',
      );
    }
    return this.issue(client, stored);
  }

  private async fromRefresh(
    client: Client,
    body: Fields,
  ): Promise<TokenResponse> {
    const token = text(body, 'refresh_token');
    const key = `refresh:${hash(token ?? '')}`;
    const grant = token ? await this.store.get<RefreshGrant>(key) : null;
    if (
      !grant ||
      grant.clientId !== client.clientId ||
      !this.isCurrent(grant) ||
      !(await this.store.take(key))
    ) {
      throw new McpOAuthError(
        'invalid_grant',
        'La conexión venció. Volvé a conectar desde Claude.',
      );
    }
    await this.store.delete(`access:${grant.accessHash}`);
    return this.issue(client, grant);
  }

  private async issue(
    client: Client,
    from: { access: McpAccess; passwordKey: string },
  ): Promise<TokenResponse> {
    const access = newToken('mpa_');
    const refresh = newToken('mpr_');
    const grant: Grant = {
      clientId: client.clientId,
      access: from.access,
      passwordKey: from.passwordKey,
    };
    const refreshGrant: RefreshGrant = { ...grant, accessHash: hash(access) };
    await Promise.all([
      this.store.set(`access:${hash(access)}`, grant, ACCESS_SECONDS),
      this.store.set(`refresh:${hash(refresh)}`, refreshGrant, REFRESH_SECONDS),
      // Keep the client registered for as long as the connection is in use.
      this.store.set(`client:${client.clientId}`, client, CLIENT_SECONDS),
    ]);
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_SECONDS,
      refresh_token: refresh,
      scope: MCP_SCOPE,
    };
  }

  private requireConfig(): McpOAuthConfig {
    if (!this.config) {
      throw new McpOAuthError(
        'temporarily_unavailable',
        'El login del MCP no está configurado.',
        404,
      );
    }
    return this.config;
  }
}
