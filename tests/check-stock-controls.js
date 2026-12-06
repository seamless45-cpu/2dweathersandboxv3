'use strict';
// The simulation control panel ships as stock dat.gui (Niels747 original look),
// not the fork's sci-fi redesign. This suite pins that revert: no custom listbox
// injection, no lucide-check theme, no deck-scan/chamfer chrome in the panel shell.
const fs = require('fs');
const root = __dirname + '/..';
const app = fs.readFileSync(root + '/app.js', 'utf8');
const html = fs.readFileSync(root + '/index.html', 'utf8');
const css = fs.readFileSync(root + '/sci-fi-ui.css', 'utf8');
const js = fs.readFileSync(root + '/sci-fi-ui.js', 'utf8');
let passed = 0, failed = 0;
function check(name, ok) { console.log((ok ? 'PASS ' : 'FAIL ') + name); if (ok) passed++; else failed++; }

check('no in-page sim-option listbox adapter is injected',
  !/setupInSimOptionLists|cleanupOptionLists|sim-option-trigger/.test(app));
check('no fork lucide-check injection or styling remains',
  !/gui-lucide-check/.test(app + html + css));
check('no sim-option menu markup or styles remain',
  !/sim-option-menu|sim-option-item/.test(html + css));
check('stock dat.gui width is kept',
  /datGui\.width = 400;/.test(app));
check('panel shell renders stock (no chamfer clip-path, scan line, or watermark animation)',
  !/deck-scan|watermark-bre|menu-iris/.test(html + css + js) &&
  !/\.dg\.ac[^{]*\{[^}]*clip-path/.test(css + html));
check('no theme rules target stock dat.gui rows/tabs anymore',
  !/\.dg\.ac \.dg\.main (li\.title|\.c \.slider|\.cr)/.test(css));
check('functionality kept: folder accordion still syncs sibling top-level folders',
  /function expandExclusive\(folder\)/.test(js));
check('functionality kept: panel can be fully hidden and reopened',
  /function hideDeck\(/.test(js) && /#deckReopenBtn/.test(js + html + css));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
