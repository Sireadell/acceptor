// Shared test helpers. Tests run fully offline: a fake chain node on
// localhost answers transaction lookups.
import http from 'node:http';

process.env.ACCEPTOR_FORCE_STUB = '1';
process.env.RECEIPTS_DIR = ':memory:';

export const OK_TX = '0x' + 'a'.repeat(64);
export const FAILED_TX = '0x' + 'b'.repeat(64);
export const MISSING_TX = '0x' + 'c'.repeat(64);

export function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

export function fakeChainNode() {
  return listen((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const { id, params } = JSON.parse(body);
      const hash = params[0];
      const result = hash === OK_TX ? { blockNumber: '0x10', status: '0x1' }
        : hash === FAILED_TX ? { blockNumber: '0x11', status: '0x0' } : null;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
  });
}

export function chainEntry(url) {
  return {
    name: 'test-chain-node', adapter: 'evm-tx-receipt', url, network: 'Test Chain',
    handles: ['tx-status'], priceUsd: 0, disclosure: 'Test disclosure: outside check, not Telegraph.',
  };
}
