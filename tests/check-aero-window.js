'use strict';
// The simulation control panel ships as stock dat.gui behavior (Niels747 original
// control set), re-skinned as a frosted Windows 7 Aero window. This suite pins the
// behavior: no custom listbox injection, no lucide-check fork, no deck-scan/chamfer
// sci-fi chrome, and the Aero reopen chip bottom-right.
const fs = require('fs');
const root = __dirname + '/..';
const app = fs.readFileSync(root + '/app.js', 'utf8');
const html = fs.readFileSync(root + '/index.html', 'utf8');
const css = fs.readFileSync(root + '/aero-ui.css', 'utf8');
const js = fs.readFileSync(root + '/aero-ui.js', 'utf8');
let passed = 0, failed = 0;
function check(name, ok) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (ok) passed++; else failed++; }

check('no in-page sim-option listbox adapter is injected',
  !/setupInSimOptionLists|cleanupOptionLists|sim-option-trigger/.test(app));
check('no fork lucide-check injection or fork styling remains',
  !/gui-lucide-check/.test(app + html + css));
check('no sim-option menu markup or styles remain',
  !/sim-option-menu|sim-option-item/.test(html + css));
check('stock dat.gui width is kept',
  /datGui\.width = 400;/.test(app));
check('panel shell keeps stock geometry (no chamfer clip-path, scan line, or watermark animation)',
  !/deck-scan|watermark-bre|menu-iris/.test(html + css + js) &&
  !/\.dg\.ac[^{]*\{[^}]*clip-path/.test(css + html));
check('Aero panel restyles dat.gui chrome without replacing its DOM',
  /\.dg\.ac \.dg\.main li\.title/.test(css) && /\.dg\.ac \.dg\.main \.c \.slider-fg/.test(css) &&
  !/sim-option-trigger/.test(css));
check('functionality kept: folder accordion still syncs sibling top-level folders',
  /function expandExclusive\(folder\)/.test(js));
check('functionality kept: panel can be fully hidden and reopened',
  /function hideDeck\(/.test(js) && /#deckReopenBtn/.test(js + html + css));
check('Close Controls tab is put back in flow so overflow clipping cannot hide it',
  /\.dg\.ac \.dg\.main \.close-button\s*\{[^}]*position:\s*sticky/.test(css) &&
  /\.dg\.ac \.dg\.main \.close-button\s*\{[^}]*bottom:\s*0/.test(css));
check('panel and its float wrapper never exceed the viewport in either axis',
  /\.dg\.ac \.dg\.main, \.dg\.ac \.dg\.main\.a\s*\{[^}]*max-width:\s*calc\(100vw - 16px\)/.test(css) &&
  /\.dg\.ac \.dg\.main, \.dg\.ac \.dg\.main\.a\s*\{[^}]*max-height:\s*calc\(100vh - 16px\)/.test(css) &&
  /\.dg\.ac \.dg\.a\s*\{[^}]*max-width:\s*calc\(100vw - 16px\)/.test(css));
check('panel restores stock scroll behavior when taller than the window',
  /\.dg\.main\.taller-than-window\s*\{[^}]*overflow-y:\s*auto/.test(css));
check('reopen chip lives in the bottom-right corner',
  /#deckReopenBtn\s*\{[^}]*right:\s*16px/.test(css) && /#deckReopenBtn\s*\{[^}]*left:\s*auto/.test(css) &&
  !/#deckReopenBtn\s*\{[^}]*left:\s*50%/.test(css));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
