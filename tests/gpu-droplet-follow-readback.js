// Optional WebGL2 validation for the droplet-follow staging path.
// Run sequentially with the Chromium NSS libraries on LD_LIBRARY_PATH:
//   LD_LIBRARY_PATH=/tmp/al2023/lib node tests/gpu-droplet-follow-readback.js

const assert = require('assert');
const fs = require('fs');
const { chromium } = require('playwright-core');

const app = fs.readFileSync('app.js', 'utf8');
const start = app.indexOf('function createDropletFollowReadback(');
const end = app.indexOf('\nfunction createHdrFBO()', start);
assert(start >= 0 && end > start);
const factorySource = app.slice(start, end);

(async () => {
  const bin = (await import(require.resolve('@sparticuz/chromium'))).default;
  const browser = await chromium.launch({
    executablePath : await bin.executablePath(),
    args : [...bin.args, '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
    headless : true
  });
  try {
    const page = await browser.newPage();
    const result = await page.evaluate(async (source) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const gl = canvas.getContext('webgl2');
      if (!gl) throw new Error('WebGL2 is unavailable');
      const createReadback = new Function(source + '\nreturn createDropletFollowReadback;')();
      const sourceBuffer = gl.createBuffer();
      const initial = new Float32Array([0, 0, -2, 0, 1, 0.25, 0.5, 2, 3, 4]);
      gl.bindBuffer(gl.ARRAY_BUFFER, sourceBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, initial, gl.STATIC_DRAW);
      // The application source buffer is also a transform-feedback target.
      // Use a TF object and unbind it, as the simulation does after each pass;
      // leaving the default TF's indexed binding alive makes WebGL reject reads.
      const transformFeedback = gl.createTransformFeedback();
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, transformFeedback);
      gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, sourceBuffer);
      gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);

      let downloads = 0;
      const originalDownload = gl.getBufferSubData;
      gl.getBufferSubData = function (...args) {
        downloads++;
        return originalDownload.apply(this, args);
      };
      const readback = createReadback(gl, 5);
      const requestResult = readback.request(sourceBuffer, 1, 42);
      if (requestResult !== null) throw new Error('the fenced request completed synchronously');
      if (downloads !== 0) throw new Error('request downloaded before its fence');
      if (readback.poll(42, true) !== null || downloads !== 0)
        throw new Error('busy-GPU deferral downloaded early');

      let sample = null;
      for (let i = 0; i < 120 && !sample; i++) {
        sample = readback.poll(42, false);
        if (!sample) await new Promise(resolve => requestAnimationFrame(resolve));
      }
      if (!sample) throw new Error('the droplet fence did not signal');
      const expected = Array.from(initial.slice(5, 10));
      const actual = Array.from(sample.values);
      if (JSON.stringify(actual) !== JSON.stringify(expected))
        throw new Error(`wrong droplet: ${JSON.stringify({ actual, expected })}`);
      if (downloads !== 1) throw new Error(`expected one staged download, got ${downloads}`);
      readback.reset();
      gl.deleteBuffer(sourceBuffer);
      gl.deleteTransformFeedback(transformFeedback);
      return { actual, downloads };
    }, factorySource);
    assert.deepStrictEqual(result.actual, [0.25, 0.5, 2, 3, 4]);
    assert.strictEqual(result.downloads, 1);
    console.log('GPU droplet follow copies one vertex, defers download, and returns the correct values');
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
