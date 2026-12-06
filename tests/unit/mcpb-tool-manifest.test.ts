import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Db } from '../../src/db/types.js';
import { registerTools, registerLocalManagementTools } from '../../src/core/tools.js';

const manifest = JSON.parse(
  readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8'),
) as {
  tools?: Array<{ name: string; description?: string }>;
  tools_generated?: boolean;
};

function registeredToolNames(): string[] {
  const names: string[] = [];
  const server = {
    registerTool(name: string) {
      names.push(name);
      return {};
    },
  } as unknown as McpServer;
  const db = {} as Db;
  registerTools(server, {
    db, env: {}, refreshExecution: 'sync',
    runEnginesInline: async () => ({ run_ids: {}, engines: [] }),
  });
  registerLocalManagementTools(server, { db, env: {} });
  return names;
}

test('MCPB manifest declares every fixed local stdio tool', () => {
  const expectedTools = registeredToolNames();
  assert.equal(new Set(expectedTools).size, expectedTools.length);
  assert.ok(expectedTools.includes('get_observation_evidence'));
  assert.equal(manifest.tools_generated ?? false, false);
  assert.equal(manifest.tools?.length, expectedTools.length);
  assert.deepEqual(
    [...(manifest.tools ?? []).map((tool) => tool.name)].sort(),
    [...expectedTools].sort(),
  );
  for (const tool of manifest.tools ?? []) {
    assert.ok(tool.description?.trim(), `${tool.name} needs a manifest description`);
  }
});
