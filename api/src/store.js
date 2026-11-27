// Receipts: kept in memory and, unless RECEIPTS_DIR is ":memory:", written
// as one JSON file each under api/data/receipts/.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const ID_SHAPE = /^rcpt_[A-Za-z0-9_-]{8,40}$/;

export function createStore(dir = process.env.RECEIPTS_DIR ?? path.resolve(here, '../data/receipts')) {
  const memory = new Map();
  const onDisk = dir !== ':memory:';
  if (onDisk) mkdirSync(dir, { recursive: true });

  return {
    newId: () => `rcpt_${randomBytes(9).toString('base64url')}`,
    isId: (id) => typeof id === 'string' && ID_SHAPE.test(id),
    save(receipt) {
      memory.set(receipt.id, receipt);
      if (onDisk) writeFileSync(path.join(dir, `${receipt.id}.json`), JSON.stringify(receipt, null, 2));
      return receipt;
    },
    get(id) {
      if (!ID_SHAPE.test(String(id))) return null;
      if (memory.has(id)) return memory.get(id);
      if (onDisk) {
        const file = path.join(dir, `${id}.json`);
        if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
      }
      return null;
    },
  };
}
