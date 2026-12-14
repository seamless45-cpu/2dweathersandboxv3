// Guard the lifecycle and readback throttles independently of rendering.
const assert = require('assert');
const fs = require('fs');
const app = fs.readFileSync('app.js', 'utf8');
assert.match(app, /const TORNADO_SCAN_MIN_MS = 4000/);
assert.match(app, /performance\.now\(\) - lastTornadoScanTime >= TORNADO_SCAN_MIN_MS/);
assert.match(app, /const TORNADO_WIND_MIN_MS = 500/);
assert.match(app, /const needsSurface = t\.surfaceCellX !== tCellX/);
assert.match(app, /t\.isWaterspout = entry\.wall\[surface \* 4\] === 2 \|\| entry\.wall\[surface \* 4\] === 7/);
assert.match(app, /iterNum - \(t\.lastUpdateIteration \?\? iterNum\)/);
assert.match(app, /1\.0 - Math\.pow\(1\.0 - rate, steps\)/);
assert.match(app, /spawnTornado\(xTexCoord, 0\.18, best\.surface, best\.surfaceType\)/);
console.log('Waterspout lifecycle and readback scheduling checks passed');
