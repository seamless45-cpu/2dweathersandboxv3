'use strict';
// Every strike type has its own channel colour and glow strength, and the strength reaches bloom.
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const shader = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const bright = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8');
const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
const app = fs.readFileSync('app.js', 'utf8');

// Run the shader's own table: the function is a plain chain of if / return.
const start = shader.indexOf('vec4 variantLook(');
const source = shader.slice(start, shader.indexOf('\n}', start) + 2)
  .replace(/vec4 variantLook\(([\s\S]*?)\)\n/, (_, args) => `function variantLook(${args.replace(/bool /g, '')})\n`)
  .replace(/upstreamLightningColor/g, '...upstream');
const context = vm.createContext({ upstream: [0.70, 0.57, 1.0], vec4: (...v) => v });
vm.runInContext(source, context);

const flags = ['isFlash', 'isPositiveIC', 'isCloudToCloud', 'isPositiveCC', 'isGeneratorStrike',
               'isExternalPositive', 'isSuperbolt', 'isHyperbolt'];
const look = (...on) => {
  const [r, g, b, glow] = context.variantLook(...flags.map(flag => on.includes(flag)));
  return { rgb: [r, g, b], glow };
};
const types = {
  negativeCG: look(),
  negativeIC: look('isFlash'),
  positiveIC: look('isFlash', 'isPositiveIC'),
  negativeCC: look('isCloudToCloud'),
  positiveCC: look('isCloudToCloud', 'isPositiveCC'),
  positiveCG: look('isExternalPositive'),
  superbolt: look('isExternalPositive', 'isSuperbolt'),
  hyperbolt: look('isExternalPositive', 'isSuperbolt', 'isHyperbolt'),
  generator: look('isGeneratorStrike'),
};

assert.deepStrictEqual(types.negativeCG, { rgb: [0.70, 0.57, 1.0], glow: 1 }, 'ordinary CG keeps the original look');
for (const [name, { rgb, glow }] of Object.entries(types)) {
  assert.strictEqual(Math.max(...rgb), 1, `${name} colour must not change the channel radiance`);
  assert(glow > 0 && glow <= 4, `${name} glow must fit what the bright pass reads back`);
}
const names = Object.keys(types);
for (const [i, a] of names.entries())
  for (const b of names.slice(i + 1)) {
    const apart = Math.hypot(...types[a].rgb.map((v, c) => v - types[b].rgb[c]));
    assert(apart > 0.1, `${a} and ${b} look the same colour`);
    assert(types[a].glow !== types[b].glow || apart > 0.25, `${a} and ${b} are hard to tell apart`);
  }
for (const [positive, negative] of [['positiveIC', 'negativeIC'], ['positiveCC', 'negativeCC'], ['positiveCG', 'negativeCG']]) {
  assert(types[positive].glow > types[negative].glow, `${positive} should glow harder than ${negative}`);
  assert(types[positive].rgb[0] > types[negative].rgb[0], `${positive} should be warmer than ${negative}`);
}
assert(types.superbolt.glow > types.positiveCG.glow && types.hyperbolt.glow > types.superbolt.glow);
// The short cloud arcs need more glow per unit of light than the long CG channel to show one.
for (const arc of ['negativeIC', 'positiveIC', 'negativeCC', 'positiveCC'])
  assert(types[arc].glow >= 1.5, `${arc} arcs are too short to glow at ${types[arc].glow}`);

// The colour replaces the hue only; the strength travels in the coverage target to the bright pass.
assert.match(shader, /lightningBoltLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/);
assert.match(shader, /lightningGlowGain = look\.a;/);
assert.match(shader, /lightningPixelCoverage \* \(1\.0 - terrainOcclusion\) \* lightningGlowGain/);
assert.match(bright, /float typeGlow = cover\.r > 1e-4 \? clamp\(cover\.g \/ cover\.r, 0\.0, 4\.0\) : 1\.0;/);
assert.match(bright, /lightning \*= lightningBloomScale \* typeGlow \*/);
assert.match(app, /\[coverage, gl\.COLOR_ATTACHMENT3, gl\.RG16F, gl\.RG\]/);
for (const program of ['isolateBrightPartsProgram', 'isolateBrightPartsGateProgram'])
  assert(app.includes(`gl.uniform1i(gl.getUniformLocation(${program}, 'lightningCoverageTex'), 3);`), program);
// Only the lightning share of the glow is shaped; other bloom is left alone.
assert.match(bright, /fragmentColor = vec4\(outputCol, min\(boltPeak, peak\)\) \* gain;/);
assert.match(post, /float bolt = isnan\(sampled\.a\) \? 0\.0 : clamp\(sampled\.a, 0\.0, peak\);/);

console.log('Variant colours, glow strengths and their path to bloom passed');
