import type { AuthorizationRequest } from 'src/app/services/mcp-oauth/McpOAuthService';

// No form-action here: Chrome applies it to the redirect after the form is
// sent, which would block going back to Claude.
export const LOGIN_PAGE_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'";

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** The client name comes from an open registration endpoint: never trust it. */
const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ESCAPES[char]);

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}</title>
<style>
:root { color-scheme: light dark; --bg: #f4f4f1; --card: #fff; --ink: #1d1d1b; --muted: #5f5f59; --line: #c9c9c2; --accent: #1d1d1b; --on-accent: #fff; --error: #a8261c; }
@media (prefers-color-scheme: dark) { :root { --bg: #171716; --card: #222220; --ink: #f1f1ec; --muted: #a9a9a1; --line: #4a4a45; --accent: #f1f1ec; --on-accent: #171716; --error: #ff9b91; } }
* { box-sizing: border-box; }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 16px; background: var(--bg); color: var(--ink); font: 16px/1.5 system-ui, sans-serif; }
main { width: 100%; max-width: 400px; padding: 28px; background: var(--card); border: 1px solid var(--line); border-radius: 12px; }
h1 { margin: 0 0 8px; font-size: 22px; line-height: 1.25; }
p { margin: 0 0 20px; color: var(--muted); overflow-wrap: anywhere; }
label { display: block; margin-bottom: 6px; font-weight: 600; }
input, button { width: 100%; padding: 12px; border-radius: 8px; font: inherit; }
input { border: 1px solid var(--line); background: var(--bg); color: var(--ink); }
button { margin-top: 16px; border: 0; background: var(--accent); color: var(--on-accent); font-weight: 600; cursor: pointer; }
input:focus-visible, button:focus-visible { outline: 3px solid #4a8df0; outline-offset: 2px; }
.error { margin: 10px 0 0; color: var(--error); }
</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

export function loginPage(
  request: AuthorizationRequest,
  error?: string,
): string {
  return page(
    'Conectar Claude con los precios de Mercado Libre',
    `<h1>Conectar Claude con los precios de Mercado Libre</h1>
<p><strong>${escapeHtml(request.clientName)}</strong> va a poder ver y cambiar los precios de las publicaciones de Soled. Al permitirlo volvés a ${escapeHtml(new URL(request.redirectUri).host)}.</p>
<form method="post" action="/oauth/authorize">
<input type="hidden" name="request_id" value="${escapeHtml(request.requestId)}">
<label for="password">Clave de acceso</label>
<input id="password" name="password" type="password" autocomplete="current-password" required autofocus${error ? ' aria-invalid="true" aria-describedby="error"' : ''}>
${error ? `<p class="error" id="error" role="alert">${escapeHtml(error)}</p>` : ''}
<button type="submit">Permitir acceso</button>
</form>`,
  );
}

export function messagePage(message: string): string {
  return page(
    'No se pudo conectar',
    `<h1>No se pudo conectar</h1><p>${escapeHtml(message)}</p>`,
  );
}
