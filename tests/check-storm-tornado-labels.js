'use strict';
const assert = require('assert');
const fs = require('fs');

const app = fs.readFileSync('app.js', 'utf8');

assert.match(app, /showStormLabels\s*:\s*false\b/, 'Storm Cell Labels default to false');
assert.match(app, /showTornadoLabels\s*:\s*true\b/, 'Tornado Labels default to true');

assert.match(app, /guiControls\.showStormLabels = guiControls\.showStormLabels === true;/);
assert.match(app, /guiControls\.showTornadoLabels = guiControls\.showTornadoLabels !== false;/);

assert.match(app, /stormLabelsVisibilityController\s*=\s*performanceFolder\.add\(guiControls,\s*'showStormLabels'\)\s*\n\s*\.name\('Storm Cell Labels'\)/);
assert.match(app, /tornadoLabelsVisibilityController\s*=\s*performanceFolder\.add\(guiControls,\s*'showTornadoLabels'\)\s*\n\s*\.name\('Tornado Labels'\)/);

assert.match(app, /function setStormLabelsVisible\(visible\)[\s\S]*?!visible && !\(guiControls && guiControls\.showTornadoLabels\)/);
assert.match(app, /function setTornadoLabelsVisible\(visible\)[\s\S]*?!visible && !\(guiControls && guiControls\.showStormLabels\)/);

assert.match(app, /function renderStormLabels\(\)[\s\S]*?const showStorms = Boolean\(guiControls && guiControls\.showStormLabels\);[\s\S]*?const showTornadoes = Boolean\(guiControls && guiControls\.showTornadoLabels\);/);
assert.match(app, /if \(Math\.abs\(screenX - placed\.screenX\) < 115 && Math\.abs\(screenY - placed\.screenY\) < 26\)\s*\n\s*screenY = clamp\(placed\.screenY - 28, 22, displayH - 36\);/);

assert.match(app, /function runStormLabelScan\(scanIter\)[\s\S]*?tornadoGate\.request\(waterTexture_1/);
assert.match(app, /function pollTornadoGate\(\)[\s\S]*?if \(!guiControls\.tornadoFormation\)[\s\S]*?if \(!gate\.found\)[\s\S]*?updateStormLabelsFromScan\(null\);[\s\S]*?dispatchStormLabelScan\(\);/);
assert.match(app, /runStormLabelScan\(iterNum\);/);

console.log('Storm cell labels (default OFF), Tornado labels (default ON), non-overlapping placement, and tornadoGate scan checks passed');
