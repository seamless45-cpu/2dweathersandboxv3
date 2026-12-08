'use strict';
// The simulation control panel ships as stock dat.gui behavior (Niels747 original
// control set), re-skinned as a frosted Windows 7 Aero window. This suite pins the
// behavior: no custom listbox injection, no lucide-check fork, no deck-scan/chamfer
// sci-fi chrome, and the Aero reopen chip top-right.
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
check('Close Controls bar sits in normal flow as the panel footer, so scrolling can never clip it',
  /\.dg\.ac \.dg\.main\s*,\s*\.dg\.ac \.dg\.main\.a\s*\{[^}]*display:\s*flex/.test(css) &&
  /\.dg\.ac \.dg\.main\s*,\s*\.dg\.ac \.dg\.main\.a\s*\{[^}]*flex-direction:\s*column/.test(css) &&
  /\.dg\.ac \.dg\.main\s*,\s*\.dg\.ac \.dg\.main\.a\s*\{[^}]*overflow:\s*hidden/.test(css) &&
  /\.dg\.ac \.dg\.main\s*>\s*ul[^}]*overflow-y:\s*auto/.test(css) &&
  /\.dg\.ac \.dg\.main\s*>\s*ul[^}]*min-height:\s*0/.test(css) &&
  /\.dg\.ac \.dg\.main \.close-button\s*\{[^}]*position:\s*static/.test(css) &&
  /\.dg\.ac \.dg\.main \.close-button\s*\{[^}]*flex:\s*0 0 auto/.test(css));
check('panel and its float wrapper never exceed the viewport in either axis',
  /\.dg\.ac \.dg\.main, \.dg\.ac \.dg\.main\.a\s*\{[^}]*max-width:\s*calc\(100vw - 16px\)/.test(css) &&
  /\.dg\.ac \.dg\.main, \.dg\.ac \.dg\.main\.a\s*\{[^}]*max-height:\s*calc\(100vh - 16px\)/.test(css) &&
  /\.dg\.ac \.dg\.a\s*\{[^}]*max-width:\s*calc\(100vw - 16px\)/.test(css));
check('the row list, not the panel, scrolls when taller than the window',
  /\.dg\.ac \.dg\.main(\.a)?\s*>\s*ul\s*\{[^}]*overflow-y:\s*auto/.test(css));
check('wheel over UI chrome never zooms the world (canvas target only)',
  /event\.target !== canvas\) \{/.test(app) &&
  /A wheel over UI chrome/.test(app));
check('panel sits fully on top of the simulation UI (above toast 9998, legend 9000, loading screen/performance tooltip 10000, cape hover tooltip 10001)',
  /\.dg\.ac\s*\{[^}]*z-index:\s*10010\s*!important/.test(css));
check('reopen chip docks in the top-right corner, flattened',
  /#deckReopenBtn\s*\{[^}]*top:\s*74px/.test(css) && /#deckReopenBtn\s*\{[^}]*right:\s*16px/.test(css) &&
  /#deckReopenBtn\s*\{[^}]*left:\s*auto/.test(css) && /#deckReopenBtn\s*\{[^}]*bottom:\s*/.test(css) === false &&
  /#deckReopenBtn\s*\{[^}]*height:\s*24px/.test(css) && /#deckReopenBtn\s*\{[^}]*border-radius:\s*3px/.test(css) &&
  !/#deckReopenBtn\s*\{[^}]*left:\s*50%/.test(css));
// Opening/closing must never move the panel or the chip out of their slots:
// hideDeck/showDeck fade, they do not translate. A translateY entrance used to
// start the panel 16px below its position — off-screen on short windows.
const stripComments = s => s.replace(/\/\/[^\n]*/g, '');
const hideDeckBody = stripComments((js.match(/function hideDeck\(\)\s*\{[\s\S]*?\n  \}/) || [''])[0]);
const showDeckBody = stripComments((js.match(/function showDeck\(\)\s*\{[\s\S]*?\n  \}/) || [''])[0]);
check('close/reopen never translates the panel or the reopen chip',
  hideDeckBody && showDeckBody && !/translate[XYZ]/.test(hideDeckBody) && !/translate[XYZ]/.test(showDeckBody));
// Same rule for the menu chrome: entrance flourishes are decorative fades; no
// element of the interactive UI ever slides into place (it can stick off-slot).
const panelEntranceBody = stripComments((js.match(/function panelEntrance\(element\)\s*\{[\s\S]*?\n  \}/) || [''])[0]);
const staggerChildrenBody = stripComments((js.match(/function staggerChildren\(panel\)\s*\{[\s\S]*?\n  \}/) || [''])[0]);
check('menu entrance flourish never translates the panel or its rows',
  panelEntranceBody && staggerChildrenBody && !/translate[XYZ]/.test(panelEntranceBody) && !/translate[XYZ]/.test(staggerChildrenBody));
console.log('\n' + passed + ' passed, ' + failed + ' failed');
if (failed) process.exitCode = 1;
