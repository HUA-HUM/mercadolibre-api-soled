import { loginPage } from './loginPage';

it('escapes the client name, which anyone can register', () => {
  const html = loginPage({
    requestId: 'r1',
    clientId: 'c1',
    clientName: '<script>alert(1)</script>',
    redirectUri: 'https://claude.ai/api/mcp/auth_callback',
    codeChallenge: 'x',
  });

  expect(html).not.toContain('<script>');
  expect(html).toContain('claude.ai');
});
