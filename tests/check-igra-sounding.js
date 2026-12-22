// Real soundings come from NOAA's IGRA archive (igra.js, ported from
// niels747/2D-Weather-Sandbox db655dc) after the meteociel scraper stopped
// working. This drives the loader against an in-memory archive (no network).
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const zlib = require('zlib');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
let failures = 0;
function check(name, condition) {
  console.log((condition ? 'ok   ' : 'FAIL ') + name);
  if (!condition) failures++;
}

/* A zip holding one deflated file: local header, central directory, end record. */
function zip(name, text) {
  const data = zlib.deflateRawSync(Buffer.from(text));
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  return Buffer.concat([local, Buffer.from(name), data, central, Buffer.from(name), end]);
}

/* IGRA v2 fixed-width level record; missing values are -9999. */
function level(surface, pressurePa, height, tempTenths, dewDepressionTenths, direction, speedTenths) {
  const f = (v, width) => String(v).padStart(width);
  return '2' + (surface ? '1' : '0') + ' ' + f(-9999, 5) + ' ' + f(pressurePa, 6) + ' ' + f(height, 5) + ' ' +
         f(tempTenths, 5) + ' ' + f(-9999, 5) + ' ' + f(dewDepressionTenths, 5) + ' ' + f(direction, 5) + ' ' +
         f(speedTenths, 5);
}

const ID = 'GMM00010868';
const block = (stamp, surfaceTempTenths) => [
  `#${ID} ${stamp} 1103   40 ncdc-gts ncdc-gts  482400   115500`,
  level(true, 95000, -9999, surfaceTempTenths, 30, 270, 50), // surface height comes from the station list
  level(false, 85000, 1457, -9999, 50, 270, 80),             // temperature gap
  level(false, 70000, -9999, 20, 60, -9999, -9999),          // height and wind gaps
  level(false, 50000, 5575, -180, 100, 270, 200),
].join('\n') + '\n';
const stationList = `${ID}  48.2442   11.5525  484.0    MUENCHEN\n`;

let archive = block('2025 06 14 23', 170) + block('2025 06 15 12', 240);
const requests = [];
const cacheStore = new Map();
const context = {
  console, Blob, Response, DecompressionStream,
  window: {caches: true},
  caches: {
    open: async () => ({
      match: async url => cacheStore.has(url) ? new Response(cacheStore.get(url)) : undefined,
      put: async (url, response) => void cacheStore.set(url, await response.arrayBuffer()),
    }),
  },
  fetch: async url => {
    requests.push(url.split('/').pop());
    if (url.endsWith('igra2-station-list.txt')) return new Response(stationList);
    if (url.endsWith(`${ID}-data.txt.zip`)) return new Response(zip('data.txt', archive));
    return new Response('not found', {status: 404});
  },
};
vm.createContext(context);
vm.runInContext(read('igra.js'), context);

const load = (iso, wmo = 10868) => {
  context.args = [wmo, iso];
  return vm.runInContext('loadIgraSounding(args[0], new Date(args[1]))', context);
};
const rejects = async (promise, pattern) => promise.then(() => false, error => pattern.test(error.message));

(async () => {
  const rows = await load('2025-06-15T12:00:00Z');
  check('returns the levels top first, as the old scraper did',
    rows.length === 4 && rows[0].p === 500 && rows[3].p === 950);
  check('every field the simulation needs is finite after gap filling',
    rows.every(r => ['alt', 'p', 't', 'td', 'vel', 'angle'].every(key => Number.isFinite(r[key]))));
  check('uses the station elevation and converts units',
    rows[3].alt === 484 && rows[3].t === 24 && rows[3].td === 21 && Math.abs(rows[3].vel - 18) < 1e-9);
  check('derives a missing height between its neighbours', rows[1].alt > rows[2].alt && rows[1].alt < rows[0].alt);

  const midnight = await load('2025-06-15T00:00:00Z');
  check('finds a 00Z sounding logged as 23Z the day before', midnight[midnight.length - 1].t === 17);

  requests.length = 0;
  await load('2025-06-15T12:00:00Z');
  check('a cached archive is not downloaded again', requests.length === 0);

  archive += block('2025 06 20 12', 200);
  const later = await load('2025-06-20T12:00:00Z');
  check('a miss in a cached archive downloads it again', later.length === 4 && requests.length === 1);

  check('reports a day without a sounding', await rejects(load('2025-07-01T12:00:00Z'), /No sounding/));
  check('reports a station missing from IGRA', await rejects(load('2025-06-15T12:00:00Z', 1010), /not in IGRA/));
  check('reports a failed download',
    await rejects(load(new Date().getUTCFullYear() + '-01-15T12:00:00Z'), /download failed \(HTTP 404\)/));

  const html = read('index.html');
  check('index.html loads igra.js before app.js', /src="igra\.js\?v=[^"]+"[\s\S]*src="app\.js\?v=/.test(html));
  check('the service worker precaches igra.js', /PRECACHE = \[[\s\S]*?'\.\/igra\.js'[\s\S]*?\];/.test(read('sw.js')));
  check('nothing still depends on the meteociel proxy', !/meteociel\.fr|cors-proxy/.test(read('app.js')));

  console.log(failures ? failures + ' failed' : 'all passed');
  process.exitCode = failures ? 1 : 0;
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
