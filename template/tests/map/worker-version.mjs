/*
 * @splunk/visualizations' Map carries its own copy of MapLibre's web worker,
 * built from one exact MapLibre version, and starts it from a blob. The main
 * thread uses whatever `maplibre-gl` npm installed. The two exchange serialised
 * classes by name, so when the versions differ the page throws
 * "can't deserialize unregistered class ..." for every tile and vector layers
 * (choropleth regions) never draw. Marker maps still look fine, which is how
 * this went unnoticed.
 *
 * Splunk declares the dependency as a range (^6.10.0), so npm is free to
 * install something newer than the embedded worker. template/package.json
 * therefore pins `maplibre-gl`; this check fails when the pin and the embedded
 * worker drift apart, typically after a @splunk/visualizations upgrade.
 *
 *   node tests/map/worker-version.mjs      (or: npm run test:map-worker)
 */
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const TPL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(TPL, 'package.json'));

const mapJs = fs.readFileSync(require.resolve('@splunk/visualizations/Map'), 'utf8');
// The embedded worker bundle keeps MapLibre's licence banner, which names the tag it was built from.
const at = mapJs.indexOf('maplibre-gl/dist/maplibre-gl-worker.mjs');
const banner = at < 0 ? null : mapJs.slice(at, at + 600).match(/maplibre-gl-js\/blob\/v(\d+\.\d+\.\d+)\//);
if (!banner) {
    console.error('Could not find the embedded MapLibre worker in @splunk/visualizations/Map.js.');
    console.error('Splunk may have changed how the map loads its worker: review this check and the maplibre-gl pin.');
    process.exit(1);
}
const embedded = banner[1];
const installed = JSON.parse(
    fs.readFileSync(path.join(path.dirname(require.resolve('maplibre-gl/dist/maplibre-gl.css')), '..', 'package.json'), 'utf8')
).version;
const viz = require('@splunk/visualizations/package.json').version;

if (embedded !== installed) {
    console.error(`MapLibre mismatch: @splunk/visualizations ${viz} embeds a worker built from ${embedded}, but maplibre-gl ${installed} is installed.`);
    console.error(`Set "maplibre-gl": "${embedded}" in template/package.json dependencies and run npm install.`);
    process.exit(1);
}
console.log(`MapLibre worker and library match: ${embedded} (@splunk/visualizations ${viz}) ✓`);
