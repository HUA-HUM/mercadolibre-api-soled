import { Logger } from '@nestjs/common';
import { scryptSync } from 'node:crypto';

const MIN_PASSWORD_LENGTH = 12;

export interface McpOAuthConfig {
  /** Public origin of this API, without trailing slash. */
  issuer: string;
  /** The MCP url, as people paste it into Claude. */
  resource: string;
  /**
   * Derived from each login password and stored with every token, so
   * changing a password disconnects whoever logged in with it.
   */
  keys: Record<McpAccess, string | null>;
}

/** read: only tools that change nothing. write: every tool. */
export type McpAccess = 'read' | 'write';

export function derivePasswordKey(password: string): string {
  return scryptSync(password, 'meli-mcp-oauth', 32).toString('hex');
}

/** null (OAuth off, fixed MCP_TOKEN only) unless both variables are set and valid. */
export function readMcpOAuthConfig(
  env: NodeJS.ProcessEnv,
): McpOAuthConfig | null {
  const url = env.MCP_PUBLIC_URL?.trim();
  const password = env.MCP_LOGIN_PASSWORD;
  const off = (reason: string) => {
    new Logger('McpOAuth').warn(`Login OAuth del MCP apagado: ${reason}`);
    return null;
  };

  if (!url || !password) {
    return off('falta MCP_PUBLIC_URL o MCP_LOGIN_PASSWORD');
  }
  if (password.length < MIN_PASSWORD_LENGTH) {
    return off(
      `MCP_LOGIN_PASSWORD necesita al menos ${MIN_PASSWORD_LENGTH} caracteres`,
    );
  }
  if (!URL.canParse(url)) return off('MCP_PUBLIC_URL no es una URL válida');

  const { origin, protocol, hostname } = new URL(url);
  if (protocol !== 'https:' && hostname !== 'localhost') {
    return off('MCP_PUBLIC_URL tiene que ser https');
  }
  return {
    issuer: origin,
    resource: `${origin}/mcp`,
    keys: {
      write: derivePasswordKey(password),
      read: readPasswordKey(env.MCP_READ_PASSWORD, password),
    },
  };
}

/** The read-only password is optional; a bad one turns off only read access. */
function readPasswordKey(
  readPassword: string | undefined,
  writePassword: string,
): string | null {
  if (!readPassword) return null;
  const skip = (reason: string) => {
    new Logger('McpOAuth').warn(`Clave de solo lectura apagada: ${reason}`);
    return null;
  };
  if (readPassword.length < MIN_PASSWORD_LENGTH) {
    return skip(
      `MCP_READ_PASSWORD necesita al menos ${MIN_PASSWORD_LENGTH} caracteres`,
    );
  }
  if (readPassword === writePassword) {
    return skip('MCP_READ_PASSWORD es igual a MCP_LOGIN_PASSWORD');
  }
  return derivePasswordKey(readPassword);
}
