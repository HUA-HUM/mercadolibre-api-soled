import { isAuthorized } from './Mcp.Controller';

describe('isAuthorized', () => {
  it('accepts the configured bearer token', () => {
    expect(isAuthorized('Bearer s3cret', 's3cret')).toBe(true);
  });

  it('rejects a wrong, missing or malformed token', () => {
    expect(isAuthorized('Bearer otro', 's3cret')).toBe(false);
    expect(isAuthorized(undefined, 's3cret')).toBe(false);
    expect(isAuthorized('s3cret', 's3cret')).toBe(false);
  });

  it('lets nobody in when MCP_TOKEN is not configured', () => {
    expect(isAuthorized('Bearer ', undefined)).toBe(false);
    expect(isAuthorized('Bearer cualquiera', '')).toBe(false);
  });
});
