'use strict';
// Every strike type keeps its established glow strength, while chromaticity
// comes from the Kelvin value supplied by the per-strike temperature cache.
const assert = require('assert'), fs = require('fs'), vm = require('vm');
const shader = fs.readFileSync('shaders/fragment/realisticDisplayShader.frag', 'utf8');
const common = fs.readFileSync('shaders/common.glsl', 'utf8');
const bright = fs.readFileSync('shaders/fragment/isolateBrightPartsShader.frag', 'utf8');
const post = fs.readFileSync('shaders/fragment/postProcessingShader.frag', 'utf8');
const app = fs.readFileSync('app.js', 'utf8');

// Execute the shader's own variantLook chain with a deterministic stand-in for
// the GLSL blackbody function. This tests argument routing without duplicating
// the numerical Planck implementation in the harness.
const helperStart = common.indexOf('vec4 variantLookWithColor(');
const wrapperStart = shader.indexOf('vec4 variantLook(');
const source = (common.slice(helperStart, common.indexOf('\n}', helperStart) + 2) + '\n' +
  shader.slice(wrapperStart, shader.indexOf('\n}', wrapperStart) + 2))
  .replace(/vec4 variantLookWithColor\(([\s\S]*?)\)\n/, (_, args) => `function variantLookWithColor(${args.replace(/\b(?:vec3|float|bool)\s+/g, '')})\n`)
  .replace(/vec4 variantLook\(([\s\S]*?)\)\n/, (_, args) => `function variantLook(${args.replace(/\b(?:float|bool)\s+/g, '')})\n`)
  .replace(/vec3 channelColor =/, 'let channelColor =');
const planck = kelvin => [Math.max(0.05, 1 - kelvin / 720000), 0.5, 1];
const context = vm.createContext({
  planckBlackbody: planck,
  vec4: (color, glow) => [...color, glow],
});
vm.runInContext(source, context);

const flags = ['isFlash', 'isPositiveIC', 'isCloudToCloud', 'isPositiveCC', 'isGeneratorStrike',
               'isExternalPositive', 'isSuperbolt', 'isHyperbolt'];
const look = (kelvin, ...on) => {
  const [r, g, b, glow] = context.variantLook(kelvin, ...flags.map(flag => on.includes(flag)));
  return { rgb: [r, g, b], glow };
};
const types = {
  negativeCG: look(30000),
  negativeIC: look(25000, 'isFlash'),
  positiveIC: look(35000, 'isFlash', 'isPositiveIC'),
  negativeCC: look(26000, 'isCloudToCloud'),
  positiveCC: look(38000, 'isCloudToCloud', 'isPositiveCC'),
  positiveCG: look(34000, 'isExternalPositive'),
  superbolt: look(52000, 'isExternalPositive', 'isSuperbolt'),
  hyperbolt: look(720000, 'isExternalPositive', 'isSuperbolt', 'isHyperbolt'),
  generator: look(30000, 'isGeneratorStrike'),
};

for (const [name, { rgb, glow }] of Object.entries(types)) {
  assert.strictEqual(Math.max(...rgb), 1, `${name} colour must not change the channel radiance`);
  assert(rgb.every(Number.isFinite) && rgb.every(x => x >= 0), `${name} colour must be finite`);
  assert(glow > 0 && glow <= 4, `${name} glow must fit what the bright pass reads back`);
}
// The exact temperature routed through variantLook determines the colour;
// equal temperatures may intentionally have equal colours.
for (const [name, kelvin] of Object.entries({ negativeCG: 30000, negativeIC: 25000, positiveIC: 35000,
  negativeCC: 26000, positiveCC: 38000, positiveCG: 34000, superbolt: 52000, hyperbolt: 720000 })) {
  assert.deepStrictEqual(types[name].rgb, planck(kelvin), `${name} must use its Kelvin temperature`);
}
assert.notDeepStrictEqual(types.negativeIC.rgb, types.superbolt.rgb, 'different temperatures must be visible');
for (const [positive, negative] of [['positiveIC', 'negativeIC'], ['positiveCC', 'negativeCC'], ['positiveCG', 'negativeCG']]) {
  assert(types[positive].glow > types[negative].glow, `${positive} should glow harder than ${negative}`);
}
assert(types.superbolt.glow > types.positiveCG.glow && types.hyperbolt.glow > types.superbolt.glow);
// The short cloud arcs need more glow per unit of light than the long CG channel to show one.
for (const arc of ['negativeIC', 'positiveIC', 'negativeCC', 'positiveCC'])
  assert(types[arc].glow >= 1.5, `${arc} arcs are too short to glow at ${types[arc].glow}`);

// The colour replaces the hue only; the strength travels in the coverage target to the bright pass.
assert.match(shader, /lightningBoltLight \+= look\.rgb \* max\(strikePeak, 0\.0\)/);
assert.match(shader, /lightningGlowGain = look\.a/);
assert.match(shader, /lightningPixelCoverage \* \(1\.0 - terrainOcclusion\) \* lightningGlowGain/);
assert.match(bright, /float typeGlow = cover\.r > 1e-4 \? clamp\(cover\.g \/ cover\.r, 0\.0, 4\.0\) : 1\.0;/);
assert.match(bright, /lightning \*= lightningBloomScale \* typeGlow \*/);
assert.match(app, /\[coverage, gl\.COLOR_ATTACHMENT3, gl\.RG16F, gl\.RG\]/);
for (const program of ['isolateBrightPartsProgram', 'isolateBrightPartsGateProgram'])
  assert(app.includes(`gl.uniform1i(getUniformLoc(${program}, 'lightningCoverageTex'), 3);`), program);
// Only the lightning share of the glow is shaped; other bloom is left alone.
assert.match(bright, /fragmentColor = vec4\(outputCol, min\(boltPeak, peak\)\) \* gain;/);
assert.match(post, /float bolt = isnan\(sampled\.a\) \? 0\.0 : clamp\(sampled\.a, 0\.0, peak\);/);

console.log('Variant temperatures, glow strengths and their path to bloom passed');
