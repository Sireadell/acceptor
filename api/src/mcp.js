// MCP surface (way B) over stdio: tools judge_job and get_receipt.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { createService, InputError, LIMITS } from './service.js';

const jobText = z.union([z.string().max(LIMITS.fieldChars), z.record(z.string(), z.unknown())]);

function asText(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] };
}
function asError(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

// ctx.telegraphKey: the caller's own Telegraph key, when they send one over HTTP.
export function createMcpServer(service = createService(), ctx = {}) {
  const server = new McpServer({ name: 'acceptor', version: '0.1.0' });

  server.registerTool('judge_job', {
    title: 'Judge a delivered job',
    description: 'Checks delivered work against the job order and returns COMPLETE (pay the seller), REJECT (refund the buyer) or HOLD (not enough evidence), with every check and a receipt id.',
    inputSchema: {
      order: jobText.describe('What the buyer asked for, as text or JSON'),
      deliverable: jobText.describe('The work the seller delivered, as text or JSON'),
      jobId: z.union([z.string().max(LIMITS.jobIdChars), z.number()]).optional().describe('Job id on the job contract, if there is one'),
      rail: z.string().max(LIMITS.railChars).optional().describe('Which job contract, for example virtuals-acp or erc8183'),
    },
  }, async (args) => {
    try {
      const receipt = await service.judge(args, ctx);
      return asText({ receiptId: receipt.id, ...receipt });
    } catch (err) {
      if (err instanceof InputError) return asError(err.message);
      return asError('Something went wrong while judging. Nothing was paid or refunded.');
    }
  });

  server.registerTool('get_receipt', {
    title: 'Get a judging receipt',
    description: 'Returns the saved receipt for an earlier judge_job call: order, claims, each check with its source and price, outside-check disclosures, and the verdict.',
    inputSchema: { receiptId: z.string().max(64).describe('The receipt id, starting with rcpt_') },
  }, async ({ receiptId }) => {
    if (!service.isReceiptId(receiptId)) return asError('That is not a receipt id. Receipt ids look like rcpt_ followed by letters and numbers.');
    const receipt = service.getReceipt(receiptId);
    return receipt ? asText(receipt) : asError(`No receipt with id ${receiptId}.`);
  });

  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const server = createMcpServer();
  await server.connect(new StdioServerTransport());
}
