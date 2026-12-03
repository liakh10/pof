// node --test site/test/publish.test.mjs
// The pages leave one topic out (site/publish-filter.mjs): every built page is scanned for it, the build is current and
// clean, the report sources and CHANGELOG.md are still whole, and the filter drops exactly what it says it drops.
// No server, no chain.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { filterMarkdown, hiddenIds, CLOSE_RE, BAN_RE } from '../publish-filter.mjs';
import { prune, PRUNE } from '../prune.mjs';
import os from 'node:os';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = p => fs.readFileSync(path.join(ROOT, p), 'utf8');
/** every page the site serves: the root pages, /docs (guides included), /reports, the badge frame and the bot link page */
const built = () => [
  ...fs.readdirSync(ROOT).filter(f => f.endsWith('.html')),
  ...['docs', 'reports', 'embed', 'bots'].flatMap(d => fs.readdirSync(path.join(ROOT, d), { recursive: true }).map(String)
    .filter(f => f.endsWith('.html') && !f.split(path.sep).includes('test')).map(f => `${d}/${f.split(path.sep).join('/')}`)),
];
const said = s => { const m = BAN_RE.exec(s); return m ? s.slice(Math.max(0, m.index - 60), m.index + 60).replace(/\s+/g, ' ') : null; };

test('copy: no built page talks about ending the project (text, attributes and anchors alike)', () => {
  const pages = built();
  assert.ok(pages.length >= 45 && pages.includes('reports/fuzz.html') && pages.includes('docs/guides/otc-deals.html'), `only ${pages.length} pages found`);
  for (const p of pages) assert.equal(said(read(p)), null, `${p} says it`);
});

test('copy: user-level closes stay (a certificate account, a room, a staged path, a deal)', () => {
  assert.match(read('docs/revocation.html'), /The account closes and its rent goes back/);
  assert.match(read('rooms.html'), /returned if you close it/);
  assert.match(read('reports/devx.html'), /the account closing/);
  assert.match(read('reports/program.html'), /close_room/);
  assert.match(read('reports/audit.html'), /close_path/);
});

test('copy: the scripts and styles that fill the pages do not say it either', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'ui')).filter(f => /\.(js|css)$/.test(f))) assert.equal(said(read(`ui/${f}`)), null, `ui/${f} says it`);
});

test('build: the committed pages are current, links resolve, no page says it', () => {
  const out = execFileSync('node', ['site/build.mjs', '--check'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  assert.match(out, /checked \d+ files \(0 differ\)/);
});

test('reports: the sources are whole, the hidden findings are not published, every other finding is', () => {
  const files = fs.readdirSync(path.join(ROOT, 'reports')).filter(f => f.endsWith('.md'));
  const src = files.map(f => read(`reports/${f}`));
  assert.ok(src.filter(s => CLOSE_RE.test(s)).length >= 3 && CLOSE_RE.test(read('CHANGELOG.md')), 'the sources no longer hold what the filter is for: check they were not edited');
  const hidden = hiddenIds(src);
  assert.deepEqual(hidden.sort(), ['FZ-08', 'FZ-19', 'LW-01']);
  const pages = files.map(f => read(`reports/${f.replace(/\.md$/, '.html')}`)).join('\n') + read('changelog.html');
  for (const id of hidden) assert.doesNotMatch(pages, new RegExp(`\\b${id}\\b`, 'i'), `${id} is still on a page`);
  let n = 0;
  for (const f of files) {
    const page = read(`reports/${f.replace(/\.md$/, '.html')}`);
    for (const id of new Set((read(`reports/${f}`).match(/^\| (?:POF|ZK|FZ|A2|CR|RK|RV|LW)-\d{2} /gm) || []).map(s => s.slice(2).trim()))) {
      if (hidden.includes(id)) continue;
      n++;
      assert.match(page, new RegExp(`\\b${id}\\b`), `${id} is missing from /reports/${f.replace(/\.md$/, '')}`);
    }
  }
  assert.ok(n >= 90, `only ${n} findings checked`);
});

test('links: no page links to an unfiltered source (a report or doc file or CHANGELOG.md, here or on GitHub)', () => {
  for (const p of built()) {
    for (const m of read(p).matchAll(/href="([^"]+)"/g)) assert.doesNotMatch(m[1], /(?:reports|docs-src)\/[\w/-]+\.md|CHANGELOG\.md/, `${p} links to ${m[1]}`);
  }
  const redirects = JSON.parse(read('vercel.json')).redirects || [];
  assert.ok(redirects.some(r => r.source.startsWith('/reports/') && r.destination === '/reports/:name'), 'the raw report sources must redirect to their pages');
  assert.ok(redirects.some(r => r.source === '/CHANGELOG.md' && r.destination === '/changelog'), 'the raw changelog must redirect to its page');
});

test('publish filter: sections, findings, columns, rows, items, clauses, sentences and code lines about it go; the rest stays', () => {
  const src = ['# R', 'In scope: 37 with `zk` (`certify_zk`, `release_note_lock`, `close_zk` and the zk paths of `revoke_spent`) and all 8 of `pof_gate`.', '',
    '## The wind-down', 'gone', '### a part of it', 'gone too', '## Results',
    'Kept sentence one. The wind-down runs last. It pays everyone. Kept sentence two; launch and wind-down never print the key.', '',
    '| commit | unit | suite | wind-down (closing.mjs) |', '|---|---|---|---|', '| `aaa` | 7/7 | 34/34, wind-down 7/7, zk 13/13 | 3/7 |', '| launch and wind-down scripts | `launch.mjs`, `wind-down.mjs` | read | - |', '',
    '| id | sev | what | status |', '|---|---|---|---|', '| FZ-07 | Low | a stale root | fixed (`Treasury.paths`; the wind-down checks it too) |', '| FZ-97 | Low | `close_config` succeeds with a buffer open | fixed |',
    '| 7 | zk | FZ-97 fix (`close_owner_record`), RK-01 | 0 |', '',
    '- **Recorded runs:** each full run is unit tests → suite → wind-down on the live state.', '  - 2026-11-25 unit=8/8 suite=35/35 closing=7/7', '- **Launch and wind-down scripts** (key handling).', '  - **LW-97 · Info:** `wind-down.mjs` must close every lock before it closes the program.', '  - kept child',
    '- ✓ wind-down in one run: config closed', '- ✓ every payer and room creator got exactly its rent back', '- ✓ expire: the account closes and its rent goes back to its payer',
    '- 2026-11-25 · fuzz · `bbb` zk build, seed 7 (9 cases, 0 unexpected): FZ-97 confirmed fixed; residual note (accepted while closing). Totals: 82 cases.', '',
    '```', 'zsh test/run.sh        # unit, suite, wind-down', 'node program/wind-down.mjs --dry', '```', '',
    '### FZ-97 · Low · A staged buffer survived the wind-down', 'gone', '### FZ-98 · Low · kept', 'Related: FZ-07, FZ-97 (x). The watch prints the account closing. Closing it needs a change to the bytes.'].join('\n');
  const ids = hiddenIds([src]);
  assert.deepEqual(ids.sort(), ['FZ-97']);
  const md = filterMarkdown(src, ids);
  assert.doesNotMatch(md, BAN_RE);
  assert.doesNotMatch(md, /FZ-97|LW-97|gone|pays everyone|3\/7|own nothing/);
  for (const kept of ['(`certify_zk`, `release_note_lock`, the zk paths of `revoke_spent`) and all 8 of `pof_gate`.', '## Results', 'Kept sentence one. Kept sentence two.',
    '| commit | unit | suite |', '| `aaa` | 7/7 | 34/34, zk 13/13 |', '| launch scripts | `launch.mjs` | read |', '| FZ-07 | Low | a stale root | fixed (`Treasury.paths`) |', '| 7 | zk | RK-01 | 0 |',
    '- **Recorded runs:**\n  - 2026-11-25 unit=8/8 suite=35/35', '- **Launch scripts** (key handling).\n  - kept child', '- ✓ expire: the account closes and its rent goes back to its payer',
    '- 2026-11-25 · fuzz · `bbb` zk build, seed 7 (9 cases, 0 unexpected). Totals: 82 cases.', 'zsh test/run.sh        # unit, suite\n```',
    '### FZ-98 · Low · kept', 'Related: FZ-07. The watch prints the account closing. Closing it needs a change to the bytes.']) assert.ok(md.includes(kept), `lost: ${kept}\n---\n${md}`);
  // text that never mentions it comes out byte for byte
  const plain = '# T\n\nA paragraph\nover two lines.\n\n- an item\n  that continues\n\n  | a | b |\n  |---|---|\n  | 1 | 2 |\n';
  assert.equal(filterMarkdown(plain), plain);
});

test('ship: raw repository files are not served (not uploaded, or removed by the last build step), what the pages and the functions load is', () => {
  const tracked = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean);
  const ignored = new Set(execFileSync('git', ['ls-files', '-c', '-i', '--exclude-from=.vercelignore'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter(Boolean));
  const pruned = f => PRUNE.some(p => f === p || f.startsWith(p + '/'));
  const served = tracked.filter(f => !ignored.has(f) && !pruned(f));
  for (const raw of ['CONTRACT.md', 'CHANGELOG.md', 'README.md', 'RINGS.md', 'SECURITY.md', 'program/wind-down.mjs', 'program/launch.mjs', 'program/idl/pof.json', 'site/build.mjs', 'site/publish-filter.mjs',
    'site/test/publish.test.mjs', 'docs-src/trust.md', 'reports/audit.md', 'audit2/test/config.test.mjs', 'vercel.crons.json', 'cli/pof.js', 'sdk/README.md'])
    assert.ok(tracked.includes(raw) && ignored.has(raw), `${raw} would be served`);
  for (const raw of ['design/instrument/index.html', 'site/prune.mjs', 'verifier/src/index.ts', 'verifier/scripts/build.mjs', 'verifier/lib/blind.mjs', 'verifier/keepers.json'])
    assert.ok(tracked.includes(raw) && !served.includes(raw), `${raw} would be served`);
  assert.deepEqual(served.filter(f => /^[^/]+\.md$|(^|\/)test\/|^(program|fuzz|audit|audit2|site|docs-src|lab|zk|bench|cli|examples|design)\/|^reports\/[^/]+\.md$/.test(f)), []);
  const cfg = JSON.parse(read('vercel.json'));
  // the Verifier bundle is built on Vercel from its own folder, then the last step removes its sources and itself
  assert.match(cfg.buildCommand, /npm --prefix verifier run build:verify && node site\/prune\.mjs --after-build$/);
  for (const f of ['site/prune.mjs', 'verifier/src/index.ts', 'verifier/scripts/build.mjs', 'verifier/lib/credit-pins.json', 'verifier/keepers.json', 'verifier/package.json', 'verifier/package-lock.json', 'verifier/idl/pof.json'])
    assert.ok(!ignored.has(f), `${f} is ignored on upload: the Vercel build needs it`);
  for (const [name, fn] of Object.entries(cfg.functions)) {
    assert.ok(served.includes(name), `${name} is ignored`);
    for (const g of String(fn.includeFiles || '').replace(/[{}]/g, '').split(',').filter(Boolean)) {
      const dir = g.split('*')[0];
      if (dir.startsWith('node_modules/')) continue;
      assert.ok(served.some(f => f.startsWith(dir)), `${g} (for ${name}) matches nothing that ships`);
    }
  }
  // the pages load ui/, client/, sdk/dist, embed/ and the film
  for (const f of ['verifier/package.json', 'verifier/dist/BUILD.json', 'verifier/idl/pof.json',
    'sdk/dist/index.js', 'sdk/package.json', 'client/pof-client.js', 'client/wallet.js', 'client/server/spr-proxy.js', 'embed/pof-badge.js', 'embed/svg.js', 'bots/link.html', 'witness/witness.js',
    'mcp/core.js', 'film/pof.mp4', 'ui/app.js', 'config.js', 'index.html', 'c.html', 'reports/audit.html', 'docs/trust.html', 'package.json', 'package-lock.json'])
    assert.ok(served.includes(f), `${f} must ship`);
});

test('ship: the prune step removes the build inputs on Vercel only, and the bundle the functions load does not read them', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pof-prune-'));
  const all = ['site/prune.mjs', 'verifier/src/index.ts', 'verifier/scripts/build.mjs', 'verifier/lib/blind.mjs', 'verifier/keepers.json', 'verifier/README.md',
    'verifier/dist/pof-verifier.mjs', 'verifier/dist/BUILD.json', 'verifier/idl/pof.json', 'verifier/package.json', 'verifier/node_modules/x/index.js', 'sdk/dist/index.js', 'api/rpc.js', 'ui/app.js', 'index.html', 'config.js'];
  for (const f of all) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'x'); }
  assert.equal(prune(dir, { dry: true }).length, 6);
  assert.ok(all.every(f => fs.existsSync(path.join(dir, f))), 'a dry run removed something');
  prune(dir);
  assert.deepEqual(all.filter(f => fs.existsSync(path.join(dir, f))), all.slice(6));
  fs.rmSync(dir, { recursive: true, force: true });
  const env = { ...process.env }; delete env.VERCEL;
  assert.match(execFileSync('node', ['site/prune.mjs', '--after-build'], { cwd: ROOT, encoding: 'utf8', env }), /nothing removed/);
  assert.ok(fs.existsSync(path.join(ROOT, 'site/build.mjs')) && fs.existsSync(path.join(ROOT, 'verifier/src/index.ts')));
  // no function, page script or bot imports the removed sources
  const code = ['api', 'ui', 'mcp', 'bots', 'witness', 'embed'].flatMap(d => fs.readdirSync(path.join(ROOT, d), { recursive: true }).map(String)
    .filter(f => /\.m?js$/.test(f) && !/(^|[\\/])(node_modules|test)[\\/]/.test(f)).map(f => `${d}/${f}`));
  for (const f of code) assert.doesNotMatch(read(f), /(?:from|import\(|require\()\s*['"][^'"]*verifier\/(?:src|scripts|lib|keepers)/, `${f} imports a removed Verifier source`);
});
