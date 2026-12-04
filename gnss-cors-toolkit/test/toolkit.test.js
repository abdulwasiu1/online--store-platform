// Quick checks for the parts that don't need a browser page.
// Run with: node --test gnss-cors-toolkit/test/*.test.js
const test = require('node:test');
const assert = require('node:assert/strict');

const Core = require('../core.js');
const Spatial = require('../spatial.js');
const GisExport = require('../gis-export.js');
const GisImport = require('../gis-import.js');
const BigImport = require('../large-import.js');
const Legend = require('../legend.js');

const square = { type: 'Polygon', coordinates: [[[46, 24], [47, 24], [47, 25], [46, 25], [46, 24]]] };

const sampleLayer = () => Core.layerSafe({
  id: 'layer_test',
  name: 'Control points',
  style: { labelColumn: 'name' },
  features: [
    { type: 'Feature', geometry: { type: 'Point', coordinates: [46.7, 24.7] }, properties: { name: 'RY01', height: 612.3 } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: [[46, 24], [46.5, 24.5]] }, properties: { name: 'Road' } },
    { type: 'Feature', geometry: square, properties: { name: 'Block' } }
  ]
});

test('distance between Riyadh and Jeddah is about 950 km', () => {
  const d = Core.distance([46.7, 24.7], [39.2, 21.5]);
  assert.ok(d > 840000 && d < 860000, `got ${d}`);
});

test('metrics for a line and a polygon', () => {
  const line = Core.metrics({ type: 'LineString', coordinates: [[0, 0], [0, 1]] });
  assert.equal(line.vertices, 2);
  assert.ok(Math.abs(line.lengthM - 111195) < 10);
  assert.equal(line.areaM2, null);

  const poly = Core.metrics(square);
  assert.equal(poly.vertices, 4);
  assert.ok(poly.areaM2 > 1.1e10 && poly.areaM2 < 1.2e10);
});

test('geometry() rejects bad polygons', () => {
  assert.throws(() => Core.geometry({ type: 'Polygon', coordinates: [[[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]]] }), /crosses or touches/);
  assert.throws(() => Core.geometry({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [0, 1]]] }), /Incomplete/);
  assert.throws(() => Core.geometry({ type: 'Point', coordinates: [190, 0] }), /Invalid coordinates/);
});

test('csvCell defuses spreadsheet formulas', () => {
  assert.equal(Core.csvCell('=SUM(A1)'), '"\'=SUM(A1)"');
  assert.equal(Core.csvCell('a"b'), '"a""b"');
});

test('rowsToFeatures builds ordered lines per group', () => {
  const rows = [['lat', 'lon', 'grp', 'ord'], ['24', '46', 'A', '2'], ['25', '47', 'A', '1'], ['20', '40', 'B', '1'], ['21', '41', 'B', '2']];
  const features = Core.rowsToFeatures(rows, { lat: 'lat', lon: 'lon', group: 'grp', order: 'ord', geometry: 'LineString' });
  assert.equal(features.length, 2);
  assert.deepEqual(features[0].geometry.coordinates, [[47, 25], [46, 24]]);
  assert.equal(features[0].properties.toolkit_group, 'A');
});

test('workspace validation keeps sample metadata from old layer names', () => {
  const ws = Core.workspaceSafe({ version: 2, layers: [{ id: 'a', name: 'Pts [SAMPLE 10/250]', features: [] }] });
  assert.equal(ws.layers[0].source.sampled, true);
  assert.equal(ws.layers[0].source.totalValid, 250);
});

test('spatial selection and buffers', () => {
  const features = [
    { geometry: { type: 'Point', coordinates: [46.5, 24.5] } },
    { geometry: { type: 'Point', coordinates: [48, 24.5] } },
    { geometry: { type: 'LineString', coordinates: [[45, 24.5], [48, 24.5]] } }
  ];
  assert.deepEqual(Spatial.selectWithin(features, square), [0, 2]);
  assert.deepEqual(Spatial.selectNear(features, [46.5, 24.5], 10), [0, 2]);

  const buffer = Spatial.bufferPoint([46.7, 24.7], 1000);
  assert.equal(buffer.coordinates[0].length, 73);
  assert.ok(Math.abs(Core.metrics(buffer).areaM2 - Math.PI * 1e6) / (Math.PI * 1e6) < 0.01);
});

test('printable report mentions the toolkit and disclaimers', () => {
  const html = Spatial.printableHTML([sampleLayer()]);
  assert.match(html, /GNSS CORS Map Toolkit/);
  assert.match(html, /not survey-grade/);
  assert.match(html, /not endorsed by GEOSA/);
});

test('shapefile export imports back with the same geometry', async () => {
  const layer = sampleLayer();
  const zip = GisExport.shapefile([layer]);
  const result = await GisImport.parse([new File([zip], 'export.zip')]);

  assert.deepEqual(result.counts, { points: 1, lines: 1, polygons: 1 });
  const point = result.features.find((f) => f.geometry.type === 'Point');
  assert.deepEqual(point.geometry.coordinates, [46.7, 24.7]);
  assert.equal(point.properties.NAME, 'RY01');
  assert.equal(point.properties.HEIGHT, 612.3);
});

test('shapefile import refuses projected data', () => {
  assert.throws(() => GisImport.parseSHP(new ArrayBuffer(100), null, 'PROJCS["WGS 84 / UTM zone 38N"]'), /Projected shapefile/);
});

test('GeoJSON and CSV exports carry the layer metadata', () => {
  const layer = sampleLayer();
  const geojson = JSON.parse(GisExport.geoJSON([layer]));
  assert.equal(geojson.features.length, 3);
  assert.equal(geojson.metadata.crs, 'EPSG:4326');

  const csv = GisExport.csv([layer]);
  assert.ok(csv.startsWith('﻿"toolkit_layer"'));
  assert.equal(csv.trim().split('\r\n').length, 1 + 1 + 2 + 5);
});

test('large CSV import samples points down to 10,000', async () => {
  let text = 'id,lat,lon\n';
  for (let i = 0; i < 12000; i++) text += `${i},${20 + (i % 100) * 0.01},${40 + Math.floor(i / 100) * 0.01}\n`;
  const file = new File([text], 'big.csv');

  const inspection = await BigImport.inspect(file);
  assert.deepEqual(inspection.headers, ['id', 'lat', 'lon']);

  const result = await BigImport.buildLayer(file, inspection, { lat: 'lat', lon: 'lon', geometry: 'Point' });
  assert.equal(result.features.length, 10000);
  assert.equal(result.stats.valid, 12000);
  assert.equal(result.partial, true);

  const density = await BigImport.buildLayer(file, inspection, { lat: 'lat', lon: 'lon', geometry: 'Point', displayMode: 'density' });
  const counted = density.features.reduce((n, f) => n + f.properties.count, 0);
  assert.equal(counted, 12000);
});

test('legend counts station health codes', () => {
  const stations = Core.stations([
    { code: 'A', lon: 46, lat: 24, health: 1 },
    { code: 'B', lon: 46, lat: 25, health: 3 },
    { code: 'C', lon: 46, lat: 26 }
  ]);
  const legend = Legend.build({ stations });
  assert.deepEqual(legend.native.counts, { 0: 0, 1: 1, 2: 0, 3: 1, unknown: 1 });
});
