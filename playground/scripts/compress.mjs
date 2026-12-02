// dbml.db addition: write .br and .gz next to every built asset (served when a
// client sends Accept-Encoding), and fail the build if any file is over 5 MiB
// RAW: the c0mpute gateway refuses bodies over 5 MiB and does not pass
// Accept-Encoding to the app, so the raw file is what it gets. vite.config.ts
// splits the bundle to stay under it.
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';

const LIMIT = 5 * 1024 * 1024;
const dir = new URL('../dist/', import.meta.url).pathname;
let worst = 0;

function walk (d) {
  for (const name of readdirSync(d)) {
    const p = join(d, name);
    if (statSync(p).isDirectory()) { walk(p); continue; }
    if (!/\.(js|css|html|svg|json|map|txt|ttf)$/.test(name)) continue;
    const raw = readFileSync(p);
    if (raw.length < 1024) continue;
    const br = brotliCompressSync(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: raw.length } });
    const gz = gzipSync(raw, { level: 9 });
    writeFileSync(p + '.br', br);
    writeFileSync(p + '.gz', gz);
    worst = Math.max(worst, raw.length);
    if (raw.length > LIMIT) console.log(`${name}: ${(raw.length / 1e6).toFixed(1)} MB raw, ${(br.length / 1e6).toFixed(1)} MB br, ${(gz.length / 1e6).toFixed(1)} MB gz`);
  }
}
walk(dir);
if (worst > LIMIT) {
  console.error(`a built file is ${(worst / 1e6).toFixed(1)} MB, over the gateway's 5 MiB limit: lower maxSize in vite.config.ts`);
  process.exit(1);
}
