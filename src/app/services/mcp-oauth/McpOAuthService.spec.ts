import { createHash } from 'node:crypto';
import type { IMcpOAuthStore } from './McpOAuthStore';
import {
  InvalidAuthorizationError,
  McpOAuthError,
  McpOAuthService,
} from './McpOAuthService';
import { readMcpOAuthConfig } from './mcpOAuthConfig';

const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const PASSWORD = 'clave-larga-de-prueba';
const VERIFIER = 'v'.repeat(50);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');

class MemoryStore implements IMcpOAuthStore {
  readonly data = new Map<string, unknown>();
  set(key: string, value: unknown) {
    this.data.set(key, value);
    return Promise.resolve();
  }
  get<T>(key: string) {
    return Promise.resolve((this.data.get(key) ?? null) as T | null);
  }
  async take<T>(key: string) {
    const value = await this.get<T>(key);
    this.data.delete(key);
    return value;
  }
  delete(key: string) {
    this.data.delete(key);
    return Promise.resolve();
  }
  increment(key: string) {
    const next = ((this.data.get(key) as number | undefined) ?? 0) + 1;
    this.data.set(key, next);
    return Promise.resolve(next);
  }
}

const READ_PASSWORD = 'clave-de-solo-lectura';

function serviceWith(
  store: IMcpOAuthStore,
  password = PASSWORD,
  readPassword: string | undefined = READ_PASSWORD,
) {
  return new McpOAuthService(
    readMcpOAuthConfig({
      MCP_PUBLIC_URL: 'https://meli.test/',
      MCP_LOGIN_PASSWORD: password,
      MCP_READ_PASSWORD: readPassword,
    }),
    store,
  );
}

async function startLogin(service: McpOAuthService, redirectUri = CALLBACK) {
  const client = await service.register({
    client_name: 'Claude',
    redirect_uris: [redirectUri],
  });
  const result = await service.start({
    client_id: client.client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    code_challenge: CHALLENGE,
    code_challenge_method: 'S256',
    state: 'abc',
    resource: 'https://meli.test/mcp',
  });
  if (result.kind !== 'login') throw new Error('expected the login page');
  return { clientId: client.client_id, requestId: result.request.requestId };
}

async function getCode(service: McpOAuthService, password = PASSWORD) {
  const { clientId, requestId } = await startLogin(service);
  const result = await service.login({
    request_id: requestId,
    password,
  });
  if (result.kind !== 'redirect') throw new Error('expected a redirect');
  const url = new URL(result.url);
  return { clientId, url, code: url.searchParams.get('code')! };
}

const codeGrant = (clientId: string, code: string) => ({
  grant_type: 'authorization_code',
  client_id: clientId,
  code,
  redirect_uri: CALLBACK,
  code_verifier: VERIFIER,
});

describe('McpOAuthService', () => {
  let store: MemoryStore;
  let service: McpOAuthService;
  beforeEach(() => {
    store = new MemoryStore();
    service = serviceWith(store);
  });

  it('goes from login to a working access token', async () => {
    const { clientId, code, url } = await getCode(service);
    expect(url.origin + url.pathname).toBe(CALLBACK);
    expect(url.searchParams.get('state')).toBe('abc');

    const tokens = await service.exchange(codeGrant(clientId, code));

    expect(await service.accessOf(tokens.access_token)).toBe('write');
    expect(await service.accessOf('mpa_inventado')).toBeNull();
    expect(await service.accessOf(tokens.refresh_token)).toBeNull();
  });

  it('gives read-only access with the read password', async () => {
    const { clientId, code } = await getCode(service, READ_PASSWORD);
    const tokens = await service.exchange(codeGrant(clientId, code));

    expect(await service.accessOf(tokens.access_token)).toBe('read');
  });

  it('keeps read access after a refresh', async () => {
    const { clientId, code } = await getCode(service, READ_PASSWORD);
    const first = await service.exchange(codeGrant(clientId, code));

    const second = await service.exchange({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: first.refresh_token,
    });

    expect(await service.accessOf(second.access_token)).toBe('read');
  });

  it('changing the write password does not disconnect read-only users', async () => {
    const { clientId, code } = await getCode(service, READ_PASSWORD);
    const tokens = await service.exchange(codeGrant(clientId, code));

    const changed = serviceWith(store, 'otra-clave-bien-larga');

    expect(await changed.accessOf(tokens.access_token)).toBe('read');
  });

  it('ignores a read password that is too short or equal to the write one', () => {
    for (const readPassword of ['corta', PASSWORD]) {
      const config = readMcpOAuthConfig({
        MCP_PUBLIC_URL: 'https://meli.test',
        MCP_LOGIN_PASSWORD: PASSWORD,
        MCP_READ_PASSWORD: readPassword,
      });
      expect(config?.keys.read).toBeNull();
      expect(config?.keys.write).toEqual(expect.any(String));
    }
  });

  it('never stores the tokens themselves', async () => {
    const { clientId, code } = await getCode(service);
    const tokens = await service.exchange(codeGrant(clientId, code));

    const stored = JSON.stringify([...store.data]);
    expect(stored).not.toContain(tokens.access_token);
    expect(stored).not.toContain(tokens.refresh_token);
    expect(stored).not.toContain(PASSWORD);
    expect(stored).not.toContain(READ_PASSWORD);
  });

  it('rejects a wrong password and lets the person retry', async () => {
    const { requestId } = await startLogin(service);

    expect(
      (await service.login({ request_id: requestId, password: 'otra' })).kind,
    ).toBe('wrong_password');
    expect(
      (await service.login({ request_id: requestId, password: PASSWORD })).kind,
    ).toBe('redirect');
  });

  it('locks logins after 20 attempts, even with the right password', async () => {
    const { requestId } = await startLogin(service);
    for (let i = 0; i < 20; i++) {
      await service.login({ request_id: requestId, password: 'otra' });
    }

    expect(
      (await service.login({ request_id: requestId, password: PASSWORD })).kind,
    ).toBe('locked');
  });

  it('accepts a code only once', async () => {
    const { clientId, code } = await getCode(service);
    await service.exchange(codeGrant(clientId, code));

    await expect(
      service.exchange(codeGrant(clientId, code)),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });

  it('rejects a code with the wrong PKCE verifier', async () => {
    const { clientId, code } = await getCode(service);

    await expect(
      service.exchange({
        ...codeGrant(clientId, code),
        code_verifier: 'x'.repeat(50),
      }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });

  it('rotates tokens on refresh: the old ones stop working', async () => {
    const { clientId, code } = await getCode(service);
    const first = await service.exchange(codeGrant(clientId, code));
    const refresh = {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: first.refresh_token,
    };

    const second = await service.exchange(refresh);

    expect(await service.accessOf(second.access_token)).toBe('write');
    expect(await service.accessOf(first.access_token)).toBeNull();
    await expect(service.exchange(refresh)).rejects.toBeInstanceOf(
      McpOAuthError,
    );
  });

  it('disconnects everyone when the password changes', async () => {
    const { clientId, code } = await getCode(service);
    const tokens = await service.exchange(codeGrant(clientId, code));
    const changed = serviceWith(store, 'otra-clave-bien-larga');

    expect(await changed.accessOf(tokens.access_token)).toBeNull();
    await expect(
      changed.exchange({
        grant_type: 'refresh_token',
        client_id: clientId,
        refresh_token: tokens.refresh_token,
      }),
    ).rejects.toMatchObject({ error: 'invalid_grant' });
  });

  it('only registers Claude or local callbacks', async () => {
    await expect(
      service.register({ redirect_uris: ['https://evil.test/cb'] }),
    ).rejects.toMatchObject({ error: 'invalid_redirect_uri' });
    await expect(
      service.register({ redirect_uris: ['http://localhost.evil.test/cb'] }),
    ).rejects.toMatchObject({ error: 'invalid_redirect_uri' });
    await expect(
      service.register({ redirect_uris: ['http://localhost:5000/callback'] }),
    ).resolves.toHaveProperty('client_id');
  });

  it('never redirects to an address the client did not register', async () => {
    const { client_id } = await service.register({ redirect_uris: [CALLBACK] });

    await expect(
      service.start({ client_id, redirect_uri: 'https://evil.test/cb' }),
    ).rejects.toBeInstanceOf(InvalidAuthorizationError);
  });

  it('requires PKCE', async () => {
    const { client_id } = await service.register({ redirect_uris: [CALLBACK] });

    const result = await service.start({
      client_id,
      redirect_uri: CALLBACK,
      response_type: 'code',
    });

    expect(result).toMatchObject({
      kind: 'redirect',
      url: expect.stringContaining('error=invalid_request') as string,
    });
  });
});

describe('readMcpOAuthConfig', () => {
  it.each([
    [{}],
    [{ MCP_PUBLIC_URL: 'https://meli.test' }],
    [{ MCP_PUBLIC_URL: 'https://meli.test', MCP_LOGIN_PASSWORD: 'corta' }],
    [{ MCP_PUBLIC_URL: 'http://meli.test', MCP_LOGIN_PASSWORD: PASSWORD }],
    [{ MCP_PUBLIC_URL: 'nada', MCP_LOGIN_PASSWORD: PASSWORD }],
  ])('keeps OAuth off with an incomplete or unsafe setup: %j', (env) => {
    expect(readMcpOAuthConfig(env)).toBeNull();
  });
});
