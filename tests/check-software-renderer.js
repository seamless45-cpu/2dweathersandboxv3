// The software-WebGL detection: if the browser is drawing the simulation on the
// CPU (SwiftShader / llvmpipe), every device lags identically no matter how
// powerful the hardware is. The app must detect that at startup, warn the user
// in-page and in the console, and never let it block startup.
'use strict';
const fs = require('fs');
const path = require('path');
const app = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const assert = require('assert');

assert.match(app, /WEBGL_debug_renderer_info/);
assert.match(app, /UNMASKED_RENDERER_WEBGL/);
assert.match(app, /swiftshader\|llvmpipe/i, 'detection must name the known software rasterisers');
assert.match(app, /softwareRendererWarning/);
assert.match(app, /console\.warn\('\[2D Weather Sandbox\] Software WebGL renderer detected/);
// The warning must not block startup or tear down rendering
assert(!/throw new Error\('Software/.test(app), 'detection failure must not abort startup');
console.log('Software-renderer detection present, non-blocking, and warns in-page and on the console');
