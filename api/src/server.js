// HTTP surface (way B): POST /judge, POST /mcp (agent tool over the web),
// GET /receipts/:id, GET /checkers, GET /health, GET /ledger.json and the ledger page at /.
//
// Public by design, so it is built not to be abused:
//   - Telegraph checks are replayed from saved answers unless the caller sends
//     their own Telegraph key in the x-telegraph-key header. A caller's key pays
//     for their own checks and is never stored or logged. Our account is never used.
//   - Each address gets a small hourly allowance, and the whole service a daily one.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createService, InputError } from './service.js';
import { loadLedger } from './ledger.js';

export const MAX_BODY_BYTES = 128 * 1024;
const here = path.dirname(fileURLToPath(import.meta.url));

export function createLimiter({ perHour = Number(process.env.RATE_PER_HOUR) || 30, perDay = Number(process.env.RATE_PER_DAY) || 1500, now = () => Date.now() } = {}) {
  const byIp = new Map();
  let dayStart = now();
  let dayCount = 0;
  return {
    take(ip) {
      const t = now();
      if (t - dayStart > 86_400_000) { dayStart = t; dayCount = 0; }
      if (dayCount >= perDay) return { ok: false, why: 'This service has reached its daily limit. Try again tomorrow, or run it yourself (see the README).' };
      const hits = (byIp.get(ip) ?? []).filter((x) => t - x < 3_600_000);
      if (hits.length >= perHour) return { ok: false, why: `Limit of ${perHour} judgements an hour per address reached. Try again later.` };
      hits.push(t);
      byIp.set(ip, hits);
      dayCount++;
      return { ok: true };
    },
  };
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type, x-telegraph-key, mcp-session-id, accept',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
};

function send(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(text), ...CORS });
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

const clientIp = (req) => String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress ?? 'unknown').split(',')[0].trim();
const callerKey = (req) => {
  const k = req.headers['x-telegraph-key'];
  return typeof k === 'string' && k.trim() ? k.trim() : undefined;
};

export function createServer(service = createService(), { limiter = createLimiter(), ledger = () => loadLedger() } = {}) {
  let page = null;
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const route = `${req.method} ${url.pathname}`;
    try {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, CORS);
        return res.end();
      }
      if (route === 'GET /' || route === 'GET /index.html') {
        page ??= readFileSync(path.resolve(here, '../public/index.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' });
        return res.end(page);
      }
      if (route === 'GET /ledger.json') {
        return send(res, 200, ledger());
      }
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
        const taken = limiter.take(clientIp(req));
        if (!taken.ok) return send(res, 429, { error: taken.why });
        const raw = await readBody(req);
        let input;
        try { input = JSON.parse(raw); } catch { return send(res, 400, { error: 'The body is not valid JSON.' }); }
        const receipt = await service.judge(input, { telegraphKey: callerKey(req) });
        return send(res, 200, { receiptId: receipt.id, receiptUrl: `/receipts/${receipt.id}`, ...receipt });
      }
      if (route === 'POST /mcp') {
        const taken = limiter.take(clientIp(req));
        if (!taken.ok) return send(res, 429, { error: taken.why });
        const raw = await readBody(req);
        let body;
        try { body = JSON.parse(raw); } catch { return send(res, 400, { error: 'The body is not valid JSON.' }); }
        // One small server per request: no sessions, nothing kept between calls.
        const [{ createMcpServer }, { StreamableHTTPServerTransport }] = await Promise.all([
          import('./mcp.js'),
          import('@modelcontextprotocol/sdk/server/streamableHttp.js'),
        ]);
        const server = createMcpServer(service, { telegraphKey: callerKey(req) });
        const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
        res.on('close', () => { transport.close(); server.close(); });
        for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
        await server.connect(transport);
        return transport.handleRequest(req, res, body);
      }
      if (['/judge', '/health', '/checkers', '/mcp', '/ledger.json'].includes(url.pathname)) {
        return send(res, 405, { error: `${req.method} is not allowed on ${url.pathname}.` });
      }
      return send(res, 404, { error: 'Unknown path. Try POST /judge, POST /mcp, GET /receipts/:id, GET /checkers, GET /ledger.json or GET /health.' });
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
  createServer(service).listen(port, '0.0.0.0', () => {
    console.log(`Acceptor API listening on port ${port} (judge core: ${service.coreKind})`);
  });
}
