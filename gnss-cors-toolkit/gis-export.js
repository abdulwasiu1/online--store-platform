// exports -> geojson, csv, kml, kmz, shapefile zip
// no libs, all built in the browser, nothing is uploaded anywhere
(() => {
  "use strict";

  const Core = globalThis.GnssCorsCore || (typeof require === 'function' ? require('./core.js') : null);

  let Enc = new TextEncoder();
  let bytesOf = (s) => Enc.encode(String(s));

  const WGS84 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137,298.257223563]],PRIMEM["Greenwich",0],UNIT["Degree",0.0174532925199433]]';

  const stemOf = (s) => String(s || 'layer').replace(/[^a-zA-Z0-9_-]/g,'_').slice(0, 35) || "layer";
  const props = (f) => (f.properties && typeof f.properties === 'object' ? f.properties : {});

  function clean_layers(layers) {
    if(!Array.isArray(layers) || !layers.length) throw Error("Choose a layer to export.");
    return layers.map((l) => Core.layerSafe(l));
  }

  function ptsOf(g) {
    if (g.type === 'Point') return [g.coordinates];
    if (g.type === "LineString") return g.coordinates;
    return g.coordinates[0];
  }

  function geoJSON(layers) {
    let clean = clean_layers(layers);
    let collection = {
      type: 'FeatureCollection',
      name: clean.length === 1 ? clean[0].name : 'GNSS CORS toolkit layers',
      metadata: {
        crs: 'EPSG:4326',
        coordinate_note: 'Longitude/latitude decimal degrees. WGS84 is assumed; original datum and epoch are not independently verified.',
        subsets: clean.map((l) => ({
          layer: l.name,
          mapped: l.features.length,
          total_valid: l.source.totalValid,
          sampled: l.source.sampled,
          aggregated: l.source.aggregated,
          grid_degrees: l.source.gridDegrees
        }))
      },
      features: clean.flatMap((l) => l.features.map((f) => ({
        type: "Feature",
        geometry: Core.geometry(f.geometry),
        properties: { ...props(f), toolkit_layer: l.name, toolkit_layer_id: l.id }
      })))
    };
    return JSON.stringify(collection, null, 2);
  }

  // csv = one row per vertex

  function csv(layers) {
    const clean = clean_layers(layers);

    const fieldsSeen = new Set();
    for (const l of clean) {
      for(const f of l.features) {
        for (let key of Object.keys(props(f))) fieldsSeen.add(key);
      }
    }
    const fields = [...fieldsSeen].slice(0, 45);

    const header = [
      "toolkit_layer", 'toolkit_layer_id', "geometry_type", 'feature_number', 'vertex_number',
      'longitude_deg', 'latitude_deg', "is_sample", "source_total_valid", 'aggregation', 'crs',
      ...fields
    ];
    let rows = [header];

    let fNo = 0;
    for (const l of clean) {
      for (const f of l.features) {
        fNo++;
        const g = Core.geometry(f.geometry);
        const a = props(f);
        ptsOf(g).forEach((p, i) => {
          rows.push([
            l.name, l.id, g.type, fNo,i + 1, p[0], p[1],
            l.source.sampled ? "YES" : 'NO',
            l.source.totalValid,
            l.source.aggregated ? 'DENSITY GRID' : "",
            'EPSG:4326',
            ...fields.map((k) => a[k] ?? '')
          ]);
        });
      }
    }

    return '﻿' + rows.map((r) => r.map(Core.csvCell).join(',')).join('\r\n') + '\r\n';
  }

  function xml(s){
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function folderDesc(l) {
    if(l.source.sampled) {
      return `SAMPLED: ${l.features.length} of ${l.source.totalValid} valid input points mapped. Export contains ONLY mapped features.`;
    }
    if (l.source.aggregated) {
      return `DENSITY AGGREGATED: ${l.source.totalValid} valid input points counted into ${l.features.length} cells. ` +
        'Export contains cell centroids and counts only, not original records.';
    }
    return 'Complete mapped layer; source datum and epoch unverified.';
  }

  function kmlGeom(g) {
    const coords = (pts) => pts.map((p) => `${p[0]},${p[1]}`).join(' ');
    if(g.type === 'Point') return `<Point><coordinates>${coords([g.coordinates])}</coordinates></Point>`;
    if (g.type === 'LineString') return `<LineString><coordinates>${coords(g.coordinates)}</coordinates></LineString>`;
    return `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords(g.coordinates[0])}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
  }

  function kml(layers) {
    const clean = clean_layers(layers);
    const out = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>',
      '<description>Coordinates assumed WGS84 longitude/latitude (EPSG:4326). Original reference frame and epoch are unverified.</description>'
    ];

    for (const l of clean) {
      out.push(`<Folder><name>${xml(l.name)}</name><description>${xml(folderDesc(l))}</description>`);

      for (const f of l.features){
        const g = Core.geometry(f.geometry);
        let a = props(f);
        let title = l.style.labelColumn
          ? String(a[l.style.labelColumn] ?? '').trim()
          : String(a.station_code ?? a.name ?? '').trim();

        out.push('<Placemark>', `<name>${xml(title)}</name>`, '<ExtendedData>');
        for (let [key, value] of Object.entries(a)){
          out.push(`<Data name="${xml(key)}"><value>${xml(value)}</value></Data>`);
        }
        out.push('</ExtendedData>', kmlGeom(g), '</Placemark>');
      }

      out.push("</Folder>");
    }

    out.push('</Document></kml>');
    return out.join("");
  }

  // zip writer (stored only, no compresion)

  const CRCtab = (() => {
    const t = new Uint32Array(256);
    for(let n = 0; n < 256; n++) {
      let c = n;
      for(let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(data) {
    let c = 0xFFFFFFFF;
    for (let b of data) c = CRCtab[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  const u16 = (view, offset, n, le = true) => view.setUint16(offset, n, le);
  const u32 = (view, offset, n,le = true) => view.setUint32(offset, n >>> 0, le);

  function zip(files) {
    const parts = [];
    const centrals = [];
    let offset = 0;

    for (let [name, content] of files) {
      if (!/^[\w./-]+$/.test(name) || name.includes('..') || name.startsWith('/')) throw Error("Invalid output ZIP name.");

      const nameBytes = bytesOf(name);
      const data = content instanceof Uint8Array ? content : bytesOf(content);
      const crc = crc32(data);

      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      u32(lv, 0, 0x04034B50);
      u16(lv, 4, 20);
      u16(lv, 6, 0x0800);
      u16(lv, 8, 0);
      u32(lv, 14, crc);
      u32(lv, 18, data.length);
      u32(lv, 22, data.length);
      u16(lv, 26, nameBytes.length);
      local.set(nameBytes, 30);
      parts.push(local, data);

      const central = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(central.buffer);
      u32(cv, 0, 0x02014B50);
      u16(cv, 4, 20);
      u16(cv, 6, 20);
      u16(cv, 8, 0x0800);
      u16(cv, 10,0);
      u32(cv, 16, crc);
      u32(cv, 20, data.length);
      u32(cv, 24, data.length);
      u16(cv, 28, nameBytes.length);
      u32(cv, 42, offset);
      central.set(nameBytes, 46);
      centrals.push(central);

      offset += local.length + data.length;
    }

    if (files.length > 65535 || offset > 0xffffffff) throw Error('ZIP exceeds traditional ZIP limits.');

    let centralSize = centrals.reduce((n, p) => n + p.length,0);
    const end = new Uint8Array(22);
    let ev = new DataView(end.buffer);
    u32(ev, 0, 0x06054B50);
    u16(ev, 8, files.length);
    u16(ev, 10, files.length);
    u32(ev, 12, centralSize);
    u32(ev, 16, offset);

    return new Blob([...parts, ...centrals,end], { type: 'application/zip' });
  }

  function kmz(layers) {
    return zip([['doc.kml', kml(layers)]]);
  }

  const SHP_TYPE = { Point: 1, LineString: 3, Polygon: 5 };

  function BBox(features){
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for(const f of features){
      for(const p of ptsOf(Core.geometry(f.geometry))) {
        box[0] = Math.min(box[0], p[0]);
        box[1] = Math.min(box[1], p[1]);
        box[2] = Math.max(box[2], p[0]);
        box[3] = Math.max(box[3], p[1]);
      }
    }
    return box.every(Number.isFinite) ? box : [0, 0, 0, 0];
  }

  // 100-byte main header shared by .shp and .shx (lengths are in 16-bit words)
  function shpHead(type, bbox, words){
    const buf = new Uint8Array(100);
    const v = new DataView(buf.buffer);
    u32(v, 0, 9994, false);
    u32(v,24, words, false);
    u32(v, 28, 1000);
    u32(v, 32, type);
    for(let i = 0; i < 4; i++) v.setFloat64(36 + 8 * i, bbox[i], true);
    return buf;
  }

  function shpRecord(type,feature) {
    const g = Core.geometry(feature.geometry);

    if (type === 1) {
      let data = new Uint8Array(20);
      const v = new DataView(data.buffer);
      u32(v, 0, 1);
      v.setFloat64(4, g.coordinates[0], true);
      v.setFloat64(12, g.coordinates[1], true);
      return data;
    }

    let points = type === 3 ? g.coordinates : g.coordinates[0];
    if(type === 5) {
      // outer rings have to be clockwise for shp
      let shoelace = 0;
      for (let j = 1; j < points.length; j++){
        shoelace += points[j - 1][0] * points[j][1] - points[j][0] * points[j - 1][1];
      }
      if (shoelace > 0) points = [...points].reverse();
    }

    const data = new Uint8Array(48 + 16 * points.length);
    const v = new DataView(data.buffer);
    u32(v, 0, type);
    const bounds = BBox([feature]);
    for(let j = 0; j < 4; j++) v.setFloat64(4 + j * 8, bounds[j], true);
    u32(v, 36, 1); // one part
    u32(v, 40, points.length);
    u32(v, 44, 0);
    points.forEach((p, j) => {
      v.setFloat64(48 + 16 * j, p[0], true);
      v.setFloat64(56 + 16 * j, p[1], true);
    });
    return data;
  }

  function shapeData(type, features){
    const records = [];
    let idxEntries = [];
    const bbox = BBox(features);
    let shpWords = 50;
    let shxWords = 50;

    for (const [i, f] of features.entries()) {
      const data = shpRecord(type, f);

      const recHdr = new Uint8Array(8);
      const rv = new DataView(recHdr.buffer);
      u32(rv, 0, i + 1, false);
      u32(rv, 4, data.length / 2, false);

      let idx = new Uint8Array(8);
      let iv = new DataView(idx.buffer);
      u32(iv, 0, shpWords, false);
      u32(iv, 4, data.length / 2, false);

      records.push(recHdr, data);
      idxEntries.push(idx);
      shpWords += (recHdr.length + data.length) / 2;
      shxWords += 4;
    }

    return {
      shp: new Uint8Array([...shpHead(type, bbox, shpWords), ...records.flatMap((x) => [...x])]),
      shx: new Uint8Array([...shpHead(type, bbox, shxWords), ...idxEntries.flatMap((x) => [...x])])
    };
  }

  // dBASE III attribute table. Field names are limited to 10 ASCII chars,
  // so a mapping CSV back to the original column names goes in the zip too
  function dbf(features) {
    const keys = [...new Set(features.flatMap((f) => Object.keys(props(f))))].slice(0,24);
    const used = new Set();

    let fields = keys.map((key) => {
      let base = String(key).replace(/[^A-Za-z0-9_]/g, '_').slice(0, 10).toUpperCase() || "FIELD";
      let name = base;
      let n = 1;
      while (used.has(name)){
        const suffix = String(n++);
        name = base.slice(0, 10 - suffix.length) + suffix;
      }
      used.add(name);

      let values = features.map((f) => props(f)[key]).filter((v) => v !== null && v !== undefined && v !== '');
      let numeric = values.length > 0 && values.every((v) =>
        typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e13 && v.toFixed(6).length <= 20);

      return numeric
        ? { name, key, type: 'N', len: 20, dec: 6 }
        : { name, key, type: "C", len: 120, dec: 0 };
    });

    const recLen = 1 + fields.reduce((n,f) => n + f.len, 0);
    const hdrLen = 32 + 32 * fields.length + 1;
    const data = new Uint8Array(hdrLen + features.length * recLen + 1);
    const v = new DataView(data.buffer);

    const now = new Date();
    data[0] = 3;
    data[1] = now.getUTCFullYear() - 1900;
    data[2] = now.getUTCMonth() + 1;
    data[3] = now.getUTCDate();
    u32(v, 4, features.length);
    u16(v,8,hdrLen);
    u16(v, 10, recLen);

    fields.forEach((f, i) => {
      const o = 32 + i * 32;
      data.set(bytesOf(f.name).subarray(0, 10), o);
      data[o + 11] = f.type.charCodeAt(0);
      data[o + 16] = f.len;
      data[o + 17] = f.dec;
    });
    data[hdrLen - 1] = 13;

    for(const [i, feature] of features.entries()){
      let o = hdrLen + i * recLen;
      data[o++] = 32; // not deleted

      for (const f of fields) {
        let val = props(feature)[f.key];
        let str = '';
        if(val !== null && val !== undefined) str = f.type === 'N' ? Number(val).toFixed(f.dec) : String(val);

        let encoded = bytesOf(str);
        if (encoded.length > f.len) {
          if (f.type === 'N') {
            encoded = bytesOf('');
          } else {
            // cut by whole chars so utf8 doesnt get chopped in half
            str = Array.from(str).reduce((acc,ch) => (bytesOf(acc + ch).length <= f.len ? acc + ch : acc), '');
            encoded = bytesOf(str);
          }
        }

        data.fill(32, o, o + f.len);
        if (f.type === "N") data.set(encoded, o + f.len - encoded.length); // right aligned
        else data.set(encoded, o);
        o += f.len;
      }
    }
    data[data.length - 1] = 26;

    const mapping = 'DBF_FIELD,ORIGINAL_COLUMN\r\n' +
      fields.map((f) => `${Core.csvCell(f.name)},${Core.csvCell(f.key)}`).join('\r\n') + '\r\n';
    return { data, mapping };
  }

  function shapefile(layers) {
    const clean = clean_layers(layers);
    const files = [];
    let notes = [];

    for (const l of clean) {
      const groups = { Point: [],LineString: [], Polygon: [] };
      for(const f of l.features) groups[f.geometry.type].push(f);

      for (const [kind, group] of Object.entries(groups)) {
        if (!group.length) continue;

        const stem = `${stemOf(l.name).slice(0, 16)}_${l.id.slice(-6)}_${kind.toLowerCase()}`;
        const dir = `${stem}/`;
        let shape = shapeData(SHP_TYPE[kind],group);
        const table = dbf(group);

        files.push(
          [dir + stem + '.shp', shape.shp],
          [dir + stem + ".shx", shape.shx],
          [dir + stem + '.dbf', table.data],
          [dir + stem + '.prj', WGS84],
          [dir + stem + ".cpg", "UTF-8"],
          [dir + 'attribute-field-map.csv', table.mapping]
        );

        let warning = '';
        if (l.source.sampled) warning = ' — SAMPLED LAYER, NOT COMPLETE SOURCE';
        else if(l.source.aggregated) warning = ' — DENSITY GRID AGGREGATES, NOT ORIGINAL POINT RECORDS';
        notes.push(`${l.name} (${kind}): ${group.length} exported, ${l.source.totalValid} input valid records${warning}.`);
      }
    }

    if (!files.length) throw Error('Selected layer has no features.');

    let readme = [
      'GNSS CORS Map Toolkit shapefile export',
      ...notes,
      'CRS: WGS84 geographic EPSG:4326 ASSUMED from input longitude/latitude. No actual datum/epoch transformation or survey-grade verification.',
      "Attribute names shortened to 10 characters for DBF format; see attribute-field-map.csv.",
      'UTF-8 encoded attributes (CPG). Long attribute values are truncated to DBF field lengths.',
      'Files contain only mapped features; source rows omitted from sampled layers are NOT included.',
      ""
    ].join('\n');
    files.push(['README.txt', readme]);

    return zip(files);
  }

  const api = Object.freeze({ geoJSON, csv, kml, kmz, shapefile, zip, crc32, WGS84 });
  if (typeof module === "object" && module.exports) module.exports = api;
  else globalThis.GnssCorsGisExport = api;
})();
