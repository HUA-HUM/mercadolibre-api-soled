import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { McpAccess } from 'src/app/services/mcp-oauth/mcpOAuthConfig';
import { createMcpServer, type McpToolDeps } from './createMcpServer';

async function toolNames(access: McpAccess): Promise<string[]> {
  const server = createMcpServer({} as McpToolDeps, { access });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(clientSide);
  const { tools } = await client.listTools();
  await client.close();
  return tools.map((tool) => tool.name);
}

describe('createMcpServer', () => {
  it('hides every tool that changes something from read-only access', async () => {
    const read = await toolNames('read');
    const write = await toolNames('write');

    expect(read).not.toContain('encolar_cambio_precios');
    expect(write).toContain('encolar_cambio_precios');
    expect(write.filter((name) => !read.includes(name)).sort()).toEqual([
      'confirm_listing_edit',
      'confirm_sku_costs',
      'encolar_cambio_precios',
      'preview_listing_edit',
      'preview_listing_revert',
      'preview_sku_costs',
    ]);
  });

  it('marks every tool visible to read-only access as read-only', async () => {
    const server = createMcpServer({} as McpToolDeps, { access: 'read' });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(clientSide);
    const { tools } = await client.listTools();
    await client.close();

    expect(
      tools.filter((tool) => tool.annotations?.readOnlyHint !== true),
    ).toEqual([]);
  });
});
