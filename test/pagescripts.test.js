/**
 * Every inline script a page ships must parse. A page script is a string in
 * our source, so a typo in it (a real line break inside a quoted string took
 * /databases down on 2026-12-04) passes every other test and only shows up as
 * a page that never leaves "Checking who you are...".
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { databasesPage } from '../src/dbpage.js';

function inlineScripts(html) {
  const out = [];
  for (const m of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc=|ld\+json/.test(m[1])) continue;
    out.push({ module: /type="module"/.test(m[1]), code: m[2] });
  }
  return out;
}

test('/databases: every inline script parses', async () => {
  const html = String(await databasesPage());
  const scripts = inlineScripts(html);
  assert.ok(scripts.some((s) => s.code.includes('whoami')), 'the page script is there');
  const dir = mkdtempSync(join(tmpdir(), 'dbml-pagescripts-'));
  try {
    scripts.forEach((s, i) => {
      const file = join(dir, 's' + i + (s.module ? '.mjs' : '.cjs'));
      writeFileSync(file, s.code);
      const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      assert.equal(r.status, 0, 'inline script ' + i + ' does not parse:\n' + r.stderr);
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
