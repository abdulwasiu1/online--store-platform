// GIS file import: KML, KMZ and ESRI shapefiles (zipped or loose .shp/.prj/.dbf).
// Shapefiles must be WGS 84 geographic - projected data is refused rather than
// silently reprojected. Unzipping uses the browser's own DecompressionStream.
(() => {
  'use strict';

  const Core = globalThis.GnssCorsCore || (typeof require === 'function' ? require('./core.js') : null);

  const MAX_FILE_BYTES = 64 * 1024 * 1024;
  const MAX_UNZIP_BYTES = 96 * 1024 * 1024;
  const MAX_ZIP_ENTRIES = 1000;
  const MAX_FEATURES = Core?.MAX_LAYER_FEATURES || 10000;

  const decoder = new TextDecoder('utf-8');

  function checkFile(f) {
    if (!f || typeof f.size !== 'number' || typeof f.arrayBuffer !== 'function' || !f.size) {
      throw Error('Choose a valid local file.');
    }
    if (f.size > MAX_FILE_BYTES) throw Error('Each input file must be 64 MiB or smaller.');
    return f;
  }

  const isGIS = (name) => /\.(kml|kmz|zip|shp)$/i.test(String(name || ''));
  const extension = (s) => (/\.([^.]+)$/.exec(String(s || '')) || [])[1]?.toLowerCase() || '';

  // reject absolute paths, ".." segments and NUL bytes
  function safeName(n) {
    return !n.startsWith('/') &&
      !n.startsWith('\\') &&
      !/(^|[\\/])\.\.(?:[\\/]|$)/.test(n) &&
      !n.includes('\0');
  }

  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[n] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  // Reads the ZIP central directory and returns the entries plus a reader for them.
  async function indexZIP(file) {
    checkFile(file);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const view = new DataView(bytes.buffer);

    let eocd = -1;
    for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 65558); p--) {
      if (view.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
    }
    if (eocd < 0) throw Error('Not a valid ZIP/KMZ archive.');

    const count = view.getUint16(eocd + 10, true);
    const dirLength = view.getUint32(eocd + 12, true);
    const dirStart = view.getUint32(eocd + 16, true);
    if (!count || count > MAX_ZIP_ENTRIES || dirStart + dirLength > bytes.length || dirStart + dirLength > eocd) {
      throw Error('ZIP directory is invalid or contains too many files.');
    }

    const entries = [];
    let pos = dirStart;
    let totalExpanded = 0;

    for (let i = 0; i < count; i++) {
      if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) throw Error('Invalid ZIP central-directory entry.');

      const flags = view.getUint16(pos + 8, true);
      const method = view.getUint16(pos + 10, true);
      const crc = view.getUint32(pos + 16, true);
      const size = view.getUint32(pos + 20, true);
      const expanded = view.getUint32(pos + 24, true);
      const nameLength = view.getUint16(pos + 28, true);
      const extraLength = view.getUint16(pos + 30, true);
      const commentLength = view.getUint16(pos + 32, true);
      const local = view.getUint32(pos + 42, true);

      if (pos + 46 + nameLength + extraLength + commentLength > bytes.length) throw Error('Truncated ZIP central directory.');
      const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLength));
      pos += 46 + nameLength + extraLength + commentLength;

      if (!safeName(name) || (flags & 1) || ![0, 8].includes(method)) throw Error('Unsafe, encrypted or unsupported ZIP entry.');
      if (size > MAX_UNZIP_BYTES || expanded > MAX_UNZIP_BYTES || totalExpanded + expanded > MAX_UNZIP_BYTES) {
        throw Error('ZIP expands beyond the 96 MiB safe limit.');
      }
      totalExpanded += expanded;

      if (entries.some((e) => e.name.toLowerCase() === name.toLowerCase())) throw Error('Duplicate names within archive.');
      entries.push({ name, flags, method, crc, size, expanded, local });
    }

    async function inflate(input, expectedSize) {
      if (typeof DecompressionStream !== 'function') throw Error('ZIP import requires a Chrome version supporting DecompressionStream.');
      const stream = new Blob([input]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      const reader = stream.getReader();
      const chunks = [];
      let total = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > MAX_UNZIP_BYTES || total > expectedSize) throw Error('ZIP entry decompressed beyond safe size.');
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }

      const out = new Uint8Array(total);
      let at = 0;
      for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
      }
      return out;
    }

    async function read(entry) {
      if (!entry || entry.name.endsWith('/')) throw Error('Missing ZIP data file.');

      const p = entry.local;
      if (p + 30 > bytes.length || view.getUint32(p, true) !== 0x04034b50) throw Error('Invalid ZIP file header.');
      const offset = p + 30 + view.getUint16(p + 26, true) + view.getUint16(p + 28, true);
      if (offset + entry.size > bytes.length) throw Error('ZIP entry is incomplete.');

      const input = bytes.subarray(offset, offset + entry.size);
      const output = entry.method === 0 ? input.slice() : await inflate(input, entry.expanded);

      if (output.length !== entry.expanded || crc32(output) !== entry.crc) {
        throw Error(`ZIP checksum or size mismatch (${entry.name}).`);
      }
      return output;
    }

    return { entries, read };
  }

  // Collects validated features; bad geometries are skipped with a warning.
  function resultBuilder() {
    const features = [];
    const warnings = [];
    const counts = { points: 0, lines: 0, polygons: 0 };
    let skipped = 0;

    function add(geometry, properties = {}) {
      if (features.length >= MAX_FEATURES) {
        throw Error(`More than ${MAX_FEATURES.toLocaleString()} geometries: split the GIS file into smaller layers. No data were silently sampled.`);
      }
      try {
        const clean = Core.validateFeatures([{ type: 'Feature', geometry, properties }])[0];
        features.push(clean);
        if (geometry.type === 'Point') counts.points++;
        else if (geometry.type === 'LineString') counts.lines++;
        else counts.polygons++;
      } catch (e) {
        skipped++;
        if (warnings.length < 5) warnings.push(`Geometry skipped: ${e.message}`);
      }
    }

    function finish() {
      if (skipped) warnings.push(`${skipped} unsupported or invalid geometries skipped.`);
      if (!features.length) throw Error('No supported valid Point, LineString or simple Polygon features found.');
      return { features, counts, warnings };
    }

    function warn(message) {
      if (warnings.length < 8) warnings.push(message);
    }

    return { add, finish, warn };
  }

  // ---- KML ----

  function kmlCoordinates(value) {
    const pairs = String(value || '').trim().split(/\s+/).filter(Boolean);
    return pairs.map((pair) => {
      const parts = pair.split(',');
      if (parts.length < 2) throw Error('Invalid KML coordinate pair.');
      const lon = Number(parts[0]);
      const lat = Number(parts[1]);
      if (!Core.coordinate([lon, lat])) throw Error('Invalid KML longitude or latitude.');
      return [lon, lat];
    });
  }

  const descendants = (el, name) => Array.from(el.getElementsByTagNameNS('*', name));
  const child = (el, name) => Array.from(el.children || []).find((x) => x.localName === name) || null;
  const childText = (el, name) => child(el, name)?.textContent?.trim() || '';

  const closeRing = (pts) => {
    if (pts.length && !(pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1])) pts.push([...pts[0]]);
    return pts;
  };

  function parseKML(input) {
    if (typeof DOMParser !== 'function') throw Error('KML XML parser is not available.');

    const source = String(input || '');
    if (source.length > MAX_UNZIP_BYTES || /<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source)) {
      throw Error('Unsafe or oversized KML XML.');
    }

    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw Error('KML document is malformed.');
    if (doc.documentElement.localName !== 'kml') throw Error('Not a KML document.');

    const result = resultBuilder();

    function addGeometry(node, properties) {
      switch (node.localName) {
        case 'Point': {
          const pts = kmlCoordinates(descendants(node, 'coordinates')[0]?.textContent);
          if (pts.length !== 1) {
            result.warn('Point must have exactly one coordinate.');
            return;
          }
          result.add({ type: 'Point', coordinates: pts[0] }, properties);
          break;
        }
        case 'LineString': {
          const pts = kmlCoordinates(descendants(node, 'coordinates')[0]?.textContent);
          result.add({ type: 'LineString', coordinates: pts }, properties);
          break;
        }
        case 'Polygon': {
          if (descendants(node, 'innerBoundaryIs').length) {
            result.warn('Polygon with holes skipped: inner rings cannot be represented safely in this toolkit.');
            return;
          }
          const outer = descendants(node, 'outerBoundaryIs')[0];
          const coordsNode = outer && descendants(outer, 'coordinates')[0];
          if (!coordsNode) {
            result.warn('Polygon missing its outer ring.');
            return;
          }
          const ring = closeRing(kmlCoordinates(coordsNode.textContent));
          result.add({ type: 'Polygon', coordinates: [ring] }, properties);
          break;
        }
        case 'MultiGeometry':
          Array.from(node.children).forEach((part) => addGeometry(part, properties));
          break;
      }
    }

    for (const placemark of descendants(doc.documentElement, 'Placemark')) {
      const properties = {
        name: childText(placemark, 'name'),
        description: childText(placemark, 'description')
      };
      for (const data of descendants(placemark, 'Data').slice(0, 20)) {
        const key = data.getAttribute('name');
        if (key && key !== '__proto__' && key !== 'constructor') properties[key] = childText(data, 'value');
      }
      for (const node of Array.from(placemark.children || [])) {
        if (['Point', 'LineString', 'Polygon', 'MultiGeometry'].includes(node.localName)) addGeometry(node, properties);
      }
    }

    return result.finish();
  }

  // ---- Shapefile ----

  function validatePRJ(prj) {
    const s = String(prj || '');
    if (!s.trim()) {
      throw Error('Shapefile missing a .prj file. CRS is unknown; export a WGS 84 geographic EPSG:4326 shapefile.');
    }
    if (/PROJCS\s*\[|PROJCRS\s*\[|PROJCRS\s*\(/i.test(s)) {
      throw Error('Projected shapefile detected. Reproject to WGS 84 geographic (EPSG:4326) in QGIS/ArcGIS before importing.');
    }
    const isWgs84 = /WGS[ _-]?(?:19)?84|EPSG[^\d]{0,10}4326/i.test(s);
    const isGeographic = /GEOGCS|GEOGCRS|GEODCRS/i.test(s);
    if (!(isWgs84 && isGeographic)) {
      throw Error('Unsupported shapefile datum/CRS. Convert the source to WGS 84 geographic EPSG:4326 first.');
    }
  }

  // Returns one properties object per record, or null for deleted records.
  function dbfRows(buffer, cpg = '') {
    if (!buffer) return [];

    const b = new Uint8Array(buffer);
    const view = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.length < 33) throw Error('Invalid DBF attributes file.');

    const count = view.getUint32(4, true);
    const headerLength = view.getUint16(8, true);
    const recordLength = view.getUint16(10, true);
    if (count > 500000 || recordLength < 1 || headerLength > b.length || headerLength + count * recordLength > b.length + 1) {
      throw Error('Invalid DBF row structure.');
    }

    const fields = [];
    for (let p = 32; p + 32 <= headerLength && b[p] !== 0x0d; p += 32) {
      const name = decoder.decode(b.subarray(p, p + 11)).replace(/\0.*$/, '').trim();
      const type = String.fromCharCode(b[p + 11]);
      const len = b[p + 16];
      if (!name || len === 0) continue;
      fields.push({ name, type, len });
    }

    let charset = 'utf-8';
    if (/1252|ansi/i.test(cpg)) charset = 'windows-1252';
    else if (/8859-1/i.test(cpg)) charset = 'iso-8859-1';

    let textDecoder;
    try {
      textDecoder = new TextDecoder(charset);
    } catch {
      textDecoder = decoder;
    }

    const rows = [];
    for (let i = 0; i < count; i++) {
      const recordStart = headerLength + i * recordLength;
      const recordEnd = headerLength + (i + 1) * recordLength;
      const deleted = b[recordStart] === 0x2a;
      const properties = {};
      let p = recordStart + 1;

      for (const field of fields) {
        if (p + field.len > recordEnd) break;
        const value = textDecoder.decode(b.subarray(p, p + field.len)).trim();
        p += field.len;

        if (!value || (fields.length > 40 && Object.keys(properties).length >= 25)) continue;

        if (['N', 'F'].includes(field.type) && Number.isFinite(Number(value))) properties[field.name] = Number(value);
        else if (field.type === 'L') properties[field.name] = /^Y|T$/i.test(value);
        else properties[field.name] = value;
      }
      rows.push(deleted ? null : properties);
    }
    return rows;
  }

  const POINT_TYPES = [1, 11, 21];
  const MULTIPOINT_TYPES = [8, 18, 28];
  const LINE_TYPES = [3, 13, 23];
  const POLYGON_TYPES = [5, 15, 25];

  function parseSHP(buffer, dbf, prj, cpg = '') {
    validatePRJ(prj);

    const bytes = new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 100 || view.getInt32(0, false) !== 9994 || view.getInt32(28, true) !== 1000) {
      throw Error('Not a valid ESRI Shapefile (.shp).');
    }
    if (view.getInt32(24, false) * 2 > bytes.length) throw Error('Truncated shapefile.');

    const attributes = dbfRows(dbf, cpg);
    const result = resultBuilder();
    const readPoint = (at) => [view.getFloat64(at, true), view.getFloat64(at + 8, true)];

    let pos = 100;
    let row = 0;

    while (pos + 8 <= bytes.length) {
      const recLength = view.getUint32(pos + 4, false) * 2;
      const start = pos + 8;
      const end = start + recLength;
      if (recLength < 4 || end > bytes.length) throw Error('Corrupt shapefile geometry record.');

      const shapeType = view.getInt32(start, true);
      const properties = attributes[row] === undefined ? { record: row + 1 } : attributes[row];
      row++;
      pos = end;

      if (properties === null || shapeType === 0) continue; // deleted row or null shape

      if (POINT_TYPES.includes(shapeType)) {
        if (start + 20 > end) throw Error('Truncated shapefile point.');
        result.add({ type: 'Point', coordinates: readPoint(start + 4) }, properties);
        continue;
      }

      if (MULTIPOINT_TYPES.includes(shapeType)) {
        if (start + 40 > end) throw Error('Truncated multipoint record.');
        const n = view.getUint32(start + 36, true);
        if (start + 40 + n * 16 > end) throw Error('Truncated multipoint list.');
        for (let i = 0; i < n; i++) {
          result.add({ type: 'Point', coordinates: readPoint(start + 40 + i * 16) }, { ...properties, subpoint: i + 1 });
        }
        continue;
      }

      if (!LINE_TYPES.includes(shapeType) && !POLYGON_TYPES.includes(shapeType)) {
        result.warn(`Unsupported shapefile geometry type ${shapeType}.`);
        continue;
      }

      if (start + 44 > end) throw Error('Truncated polygon/polyline record.');
      const numParts = view.getUint32(start + 36, true);
      const numPoints = view.getUint32(start + 40, true);
      const partsAt = start + 44;
      const pointsAt = partsAt + 4 * numParts;
      if (!numParts || numParts > 50000 || numPoints > 100000 || pointsAt + numPoints * 16 > end) {
        throw Error('Invalid shapefile part indices or points.');
      }

      const partStarts = [];
      for (let i = 0; i < numParts; i++) partStarts.push(view.getUint32(partsAt + 4 * i, true));
      if (partStarts[0] !== 0 || partStarts.some((x, i) => x >= numPoints || (i && x <= partStarts[i - 1]))) {
        throw Error('Invalid shapefile part ordering.');
      }

      if (POLYGON_TYPES.includes(shapeType) && numParts > 1) {
        result.warn('Multipart/hole polygon skipped to avoid misrepresenting boundaries. Export simple polygons without holes.');
        continue;
      }

      for (let i = 0; i < numParts; i++) {
        const first = partStarts[i];
        const last = i + 1 < numParts ? partStarts[i + 1] : numPoints;
        const pts = [];
        for (let j = first; j < last; j++) pts.push(readPoint(pointsAt + j * 16));

        if (LINE_TYPES.includes(shapeType)) {
          result.add({ type: 'LineString', coordinates: pts }, { ...properties, part: i + 1 });
        } else {
          result.add({ type: 'Polygon', coordinates: [closeRing(pts)] }, properties);
        }
      }
    }

    if (pos !== bytes.length) throw Error('Shapefile has incomplete geometry headers.');
    return result.finish();
  }

  async function parseShapefileZip(archive) {
    const shpEntries = archive.entries.filter((e) => /\.shp$/i.test(e.name));
    if (!shpEntries.length) throw Error('ZIP contains no .shp file. For KML compressed as ZIP, rename to .kmz.');

    const combined = { features: [], warnings: [], counts: { points: 0, lines: 0, polygons: 0 } };
    const readOptional = async (entry) => (entry ? await archive.read(entry) : null);

    for (const shp of shpEntries) {
      const stem = shp.name.replace(/\.shp$/i, '');
      const sidecar = (ext) => archive.entries.find((e) => e.name.toLowerCase() === `${stem}.${ext}`.toLowerCase());

      const prjEntry = sidecar('prj');
      if (!prjEntry) throw Error(`Shapefile ${shp.name} lacks a .prj. Import WGS 84 geographic EPSG:4326 data.`);

      const shpBytes = await readOptional(shp);
      const dbfBytes = await readOptional(sidecar('dbf'));
      const prjText = decoder.decode(await readOptional(prjEntry));
      const cpgBytes = await readOptional(sidecar('cpg'));

      const part = parseSHP(shpBytes, dbfBytes, prjText, cpgBytes ? decoder.decode(cpgBytes) : '');
      if (combined.features.length + part.features.length > MAX_FEATURES) {
        throw Error(`Shapefile archive contains more than ${MAX_FEATURES.toLocaleString()} features; split it into smaller files.`);
      }

      const sourceFile = shp.name.split('/').at(-1);
      for (const f of part.features) {
        f.properties.source_file = sourceFile;
        combined.features.push(f);
      }
      for (const type of Object.keys(combined.counts)) combined.counts[type] += part.counts[type];
      combined.warnings.push(...part.warnings.map((w) => `${shp.name}: ${w}`));
    }

    return combined;
  }

  async function parse(files) {
    if (!Array.isArray(files) || !files.length) throw Error('Select a KML, KMZ or shapefile.');

    const file = checkFile(files.find((f) => isGIS(f.name)) || files[0]);
    const ext = extension(file.name);

    if (ext === 'kml') return parseKML(await file.text());

    if (ext === 'kmz') {
      const archive = await indexZIP(file);
      const find = (re) => archive.entries.find((x) => !x.name.endsWith('/') && re.test(x.name));
      const entry = find(/(^|\/)doc\.kml$/i) || find(/\.kml$/i);
      if (!entry) throw Error('KMZ contains no KML file.');
      return parseKML(decoder.decode(await archive.read(entry)));
    }

    if (ext === 'zip') return parseShapefileZip(await indexZIP(file));

    if (ext === 'shp') {
      const stem = file.name.replace(/\.shp$/i, '').toLowerCase();
      const sidecar = (e) => files.find((f) => f.name.toLowerCase() === `${stem}.${e}`);

      const prj = sidecar('prj');
      if (!prj) throw Error('Select the .shp and matching .prj together; optional .dbf and .cpg files may be added.');
      for (const f of files) checkFile(f);

      const dbf = sidecar('dbf');
      const cpg = sidecar('cpg');
      return parseSHP(
        await file.arrayBuffer(),
        dbf ? await dbf.arrayBuffer() : null,
        await prj.text(),
        cpg ? await cpg.text() : ''
      );
    }

    throw Error('Supported GIS inputs: KML, KMZ, Shapefile ZIP or loose .shp with .prj.');
  }

  const api = Object.freeze({ MAX_FILE_BYTES, MAX_FEATURES, isGIS, checkFile, parse, parseKML, parseSHP, indexZIP });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.GnssCorsGisImport = api;
})();
