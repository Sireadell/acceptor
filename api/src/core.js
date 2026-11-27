// Loads the real judge from agent/src/judge.js when it exists, otherwise the
// local stub with the same shape. Everything in api/ imports the judge from
// here, so swapping to the real one needs no other change.
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const realPath = path.resolve(here, '../../agent/src/judge.js');

let mod;
let kind;
if (process.env.ACCEPTOR_FORCE_STUB !== '1' && existsSync(realPath)) {
  mod = await import(pathToFileURL(realPath).href);
  kind = 'real';
} else {
  mod = await import('./stub-judge.js');
  kind = 'stub';
}

export const judgeJob = mod.judgeJob;
export const telegraphChecker = mod.telegraphChecker;
export const coreKind = kind;
