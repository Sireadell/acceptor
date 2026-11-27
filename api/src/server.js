// HTTP surface (way B): POST /judge, GET /receipts/:id, GET /health, GET /checkers
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { createService, InputError } from './service.js';

export const MAX_BODY_BYTES = 128 * 1024;

function send(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error(`Request is too large (limit ${MAX_BODY_BYTES / 1024} KB).`), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createServer(service = createService()) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname}`;
    try {
      if (route === 'GET /health') {
        return send(res, 200, { ok: true, judgeCore: service.coreKind });
      }
      if (route === 'GET /checkers') {
        return send(res, 200, service.listCheckers());
      }
      if (req.method === 'GET' && url.pathname.startsWith('/receipts/')) {
        const id = decodeURIComponent(url.pathname.slice('/receipts/'.length));
        if (!service.isReceiptId(id)) return send(res, 400, { error: 'That is not a receipt id. Receipt ids look like rcpt_ followed by letters and numbers.' });
        const receipt = service.getReceipt(id);
        if (!receipt) return send(res, 404, { error: `No receipt with id ${id}.` });
        return send(res, 200, receipt);
      }
      if (route === 'POST /judge') {
        const type = req.headers['content-type'] ?? '';
        if (!type.includes('application/json')) return send(res, 415, { error: 'Send the job as JSON with the header content-type: application/json.' });
        const raw = await readBody(req);
        let input;
        try { input = JSON.parse(raw); } catch { return send(res, 400, { error: 'The body is not valid JSON.' }); }
        const receipt = await service.judge(input);
        return send(res, 200, { receiptId: receipt.id, receiptUrl: `/receipts/${receipt.id}`, ...receipt });
      }
      if (['/judge', '/health', '/checkers'].includes(url.pathname)) {
        return send(res, 405, { error: `${req.method} is not allowed on ${url.pathname}.` });
      }
      return send(res, 404, { error: 'Unknown path. Try POST /judge, GET /receipts/:id, GET /checkers or GET /health.' });
    } catch (err) {
      if (err instanceof InputError) return send(res, 400, { error: err.message });
      if (err.status === 413) return send(res, 413, { error: err.message });
      console.error(err);
      return send(res, 500, { error: 'Something went wrong while judging. Nothing was paid or refunded.' });
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT) || 8787;
  const service = createService();
  createServer(service).listen(port, () => {
    console.log(`Acceptor API listening on http://localhost:${port} (judge core: ${service.coreKind})`);
  });
}
