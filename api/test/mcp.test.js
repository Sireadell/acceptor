import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const here = path.dirname(fileURLToPath(import.meta.url));

test('MCP server lists judge_job and get_receipt, and both work', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'acceptor-mcp-'));
  const registry = path.join(dir, 'checkers.json');
  writeFileSync(registry, JSON.stringify({ checkers: [] })); // offline: no outside checks

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve(here, '../src/mcp.js')],
    env: { ...process.env, ACCEPTOR_FORCE_STUB: '1', RECEIPTS_DIR: ':memory:', ACCEPTOR_CHECKERS: registry },
  });
  const client = new Client({ name: 'acceptor-test', version: '0.0.0' });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name).sort(), ['get_receipt', 'judge_job']);

    const judged = await client.callTool({ name: 'judge_job', arguments: { order: 'Write a poem.', deliverable: 'Roses are red.' } });
    const body = JSON.parse(judged.content[0].text);
    assert.equal(body.verdict, 'HOLD');
    assert.match(body.receiptId, /^rcpt_/);

    const got = await client.callTool({ name: 'get_receipt', arguments: { receiptId: body.receiptId } });
    assert.equal(JSON.parse(got.content[0].text).id, body.receiptId);

    const bad = await client.callTool({ name: 'get_receipt', arguments: { receiptId: 'nope' } });
    assert.equal(bad.isError, true);
  } finally {
    await client.close();
  }
});
