// Core helpers: validation, measurements and plain-text exports.
// No dependencies, so the same file runs in the extension and under node for testing.
(() => {
  'use strict';

  const R = 6371008.8; // mean Earth radius (m)
  const RAD = Math.PI / 180;

  const MAX_STATIONS = 1000;
  const MAX_VERTICES = 1000;
  const MAX_FEATURES = 200;
  const MAX_LAYERS = 30;
  const MAX_LAYER_FEATURES = 10000;
  const MAX_TOTAL_VERTICES = 100000;
  const MAX_WORKSPACE_FEATURES = 30000;

  const MARKER_SHAPES = Object.freeze(['circle', 'square', 'diamond', 'triangle', 'star', 'cross']);
  const BLOCKED_KEYS = ['__proto__', 'constructor', 'prototype'];
  const DATUM_NOTE = 'Source map EPSG:4326; geodetic datum/epoch unverified';

  const isNum = (n) => typeof n === 'number' && Number.isFinite(n);

  function coordinate(p) {
    return Array.isArray(p) && p.length === 2 && p.every(isNum) &&
      Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
  }

  // strip control characters and cap the length
  function text(value, max = 100) {
    if (typeof value !== 'string') return '';
    return value.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, max);
  }

  const healthCode = (v) => (Number.isInteger(v) && v >= 0 && v <= 3 ? v : null);

  function sanitizeStatuses(value) {
    const v = value && typeof value === 'object' ? value : {};
    return {
      sensor: healthCode(v.sensor),
      realTime: healthCode(v.realTime),
      postprocessing: healthCode(v.postprocessing),
      storage: Array.isArray(v.storage) ? v.storage.slice(0, 12).map(healthCode) : [],
      network: Array.isArray(v.network) ? v.network.slice(0, 12).map(healthCode) : []
    };
  }

  function stations(input) {
    if (!Array.isArray(input) || input.length > MAX_STATIONS) throw new Error('Invalid station list.');

    const seen = new Set();
    const list = input.map((s) => {
      const bad = !s ||
        !coordinate([s.lon, s.lat]) ||
        typeof s.code !== 'string' ||
        !/^[A-Za-z0-9_-]{1,24}$/.test(s.code) ||
        seen.has(s.code);
      if (bad) throw new Error('Invalid or duplicate station.');
      seen.add(s.code);

      return {
        code: s.code,
        name: text(s.name),
        lon: s.lon,
        lat: s.lat,
        height: isNum(s.height) ? s.height : null,
        receiver: text(s.receiver),
        health: healthCode(s.health),
        statuses: sanitizeStatuses(s.statuses)
      };
    });

    return list.sort((a, b) => a.code.localeCompare(b.code));
  }

  const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

  function geometry(g) {
    if (!g || !['Point', 'LineString', 'Polygon'].includes(g.type)) throw new Error('Unsupported geometry.');

    let points;
    if (g.type === 'Point') points = [g.coordinates];
    else if (g.type === 'Polygon') points = g.coordinates?.[0];
    else points = g.coordinates;

    if (g.type === 'Polygon' && (!Array.isArray(g.coordinates) || g.coordinates.length !== 1)) {
      throw new Error('Only simple polygons are supported.');
    }
    if (!Array.isArray(points) || points.length > MAX_VERTICES || !points.every(coordinate)) {
      throw new Error('Invalid coordinates or vertex limit exceeded.');
    }

    points = points.map((p) => p.slice());

    const incomplete =
      (g.type === 'Point' && points.length !== 1) ||
      (g.type === 'LineString' && points.length < 2) ||
      (g.type === 'Polygon' && (points.length < 4 || !samePoint(points[0], points.at(-1))));
    if (incomplete) throw new Error('Incomplete geometry.');

    if (g.type === 'Polygon') {
      const distinct = new Set(points.slice(0, -1).map((p) => p.join(',')));
      if (distinct.size !== points.length - 1) throw new Error('Polygon contains repeated vertices.');
      if (points.some((p, i) => i && Math.abs(p[0] - points[i - 1][0]) > 180)) {
        throw new Error('Polygons crossing the date line are not supported.');
      }
      if (selfIntersects(points)) throw new Error('Polygon crosses or touches itself. Redraw a simple boundary.');
      if (area(points) < 0.01) throw new Error('Polygon has no measurable area.');
    }

    if (g.type === 'Point') return { type: 'Point', coordinates: points[0] };
    if (g.type === 'Polygon') return { type: 'Polygon', coordinates: [points] };
    return { type: 'LineString', coordinates: points };
  }

  // Checks every pair of non-adjacent edges of a closed ring.
  function selfIntersects(ring) {
    const EPS = 1e-12;
    const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const onSegment = (a, b, c) =>
      Math.abs(cross(a, b, c)) < EPS &&
      c[0] >= Math.min(a[0], b[0]) - EPS && c[0] <= Math.max(a[0], b[0]) + EPS &&
      c[1] >= Math.min(a[1], b[1]) - EPS && c[1] <= Math.max(a[1], b[1]) + EPS;

    const last = ring.length - 1;
    for (let i = 0; i < last; i++) {
      for (let j = i + 2; j < last; j++) {
        if (i === 0 && j === last - 1) continue; // first and last edge share the closing vertex

        const a = ring[i], b = ring[i + 1], c = ring[j], d = ring[j + 1];
        const d1 = cross(a, b, c), d2 = cross(a, b, d);
        const d3 = cross(c, d, a), d4 = cross(c, d, b);

        if ((d1 * d2 < 0 && d3 * d4 < 0) ||
            onSegment(a, b, c) || onSegment(a, b, d) ||
            onSegment(c, d, a) || onSegment(c, d, b)) {
          return true;
        }
      }
    }
    return false;
  }

  // haversine
  function distance(a, b) {
    if (!coordinate(a) || !coordinate(b)) throw new Error('Invalid coordinate.');
    const dLat = (b[1] - a[1]) * RAD;
    const dLon = (b[0] - a[0]) * RAD;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(Math.min(1, Math.max(0, h))));
  }

  // spherical polygon area of a closed ring, in m²
  function area(ring) {
    let sum = 0;
    for (let i = 1; i < ring.length; i++) {
      const prev = ring[i - 1], cur = ring[i];
      sum += (cur[0] - prev[0]) * RAD * (2 + Math.sin(prev[1] * RAD) + Math.sin(cur[1] * RAD));
    }
    const a = Math.abs(sum * R * R / 2);
    return Math.min(a, 4 * Math.PI * R * R - a);
  }

  function metrics(input) {
    const g = geometry(input);
    if (g.type === 'Point') return { lengthM: 0, areaM2: null, segmentsM: [], vertices: 1 };

    const pts = g.type === 'Polygon' ? g.coordinates[0] : g.coordinates;
    const segmentsM = pts.slice(1).map((p, i) => distance(pts[i], p));
    return {
      lengthM: segmentsM.reduce((sum, d) => sum + d, 0),
      areaM2: g.type === 'Polygon' ? area(pts) : null,
      segmentsM,
      vertices: pts.length - (g.type === 'Polygon' ? 1 : 0)
    };
  }

  function nearest(point, list, count = 5) {
    if (!coordinate(point)) throw new Error('Invalid coordinate.');
    const limit = Math.min(10, Math.max(1, count));
    return list
      .map((s) => ({ ...s, distanceM: distance(point, [s.lon, s.lat]) }))
      .sort((a, b) => a.distanceM - b.distanceM || a.code.localeCompare(b.code))
      .slice(0, limit);
  }

  // Quote a CSV cell and defuse anything Excel would treat as a formula.
  function csvCell(value) {
    let s = value == null ? '' : String(value);
    if (/^[\s]*[=+\-@]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
  }

  const toCSV = (rows) => '﻿' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';

  function stationCSV(list, capturedAt) {
    const rows = [[
      'station_code', 'station_name', 'latitude_deg', 'longitude_deg', 'height_as_reported', 'receiver',
      'health_code', 'real_time_health', 'postprocessing_health', 'storage_health_first',
      'network_health_first', 'captured_at_utc', 'datum', 'height_reference'
    ]];
    for (const s of stations(list)) {
      rows.push([
        s.code, s.name, s.lat, s.lon, s.height, s.receiver, s.health,
        s.statuses.realTime, s.statuses.postprocessing,
        s.statuses.storage[0] ?? null, s.statuses.network[0] ?? null,
        capturedAt, DATUM_NOTE, 'Unverified'
      ]);
    }
    return toCSV(rows);
  }

  function stationGeoJSON(list, capturedAt) {
    return {
      type: 'FeatureCollection',
      features: stations(list).map((s) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
        properties: {
          station_code: s.code,
          station_name: s.name,
          height_as_reported: s.height,
          receiver: s.receiver,
          health_code: s.health,
          real_time_health: s.statuses.realTime,
          postprocessing_health: s.statuses.postprocessing,
          storage_health_first: s.statuses.storage[0] ?? null,
          network_health_first: s.statuses.network[0] ?? null,
          captured_at_utc: capturedAt,
          datum_note: DATUM_NOTE,
          height_reference: 'Unverified'
        }
      }))
    };
  }

  function drawingsGeoJSON(drawings) {
    if (!Array.isArray(drawings) || drawings.length > MAX_FEATURES) throw new Error('Drawing limit exceeded.');
    return {
      type: 'FeatureCollection',
      features: drawings.map((d) => ({
        type: 'Feature',
        geometry: geometry(d.geometry),
        properties: {
          id: d.id,
          label: text(d.label),
          ...metrics(d.geometry),
          measurement: 'Spherical approximation; mean Earth radius 6371008.8 m; not survey-grade',
          height_used: false
        }
      }))
    };
  }

  // Health codes are categories, not scores - never add them up.
  function healthLabel(v) {
    if (v === 1) return 'Active';
    if (v === 2) return 'Communication / Latency Issues';
    if (v === 3) return 'No data received';
    if (v === 0) return 'Code 0 (unspecified)';
    return 'Unknown';
  }

  const sensorCode = (s) => s.statuses.sensor ?? s.health;
  const firstStorage = (s) => s.statuses.storage[0] ?? null;
  const firstNetwork = (s) => s.statuses.network[0] ?? null;

  function healthSummary(list) {
    const checked = stations(list);
    const indicators = [
      ['Sensor health', sensorCode],
      ['Real-time processing', (s) => s.statuses.realTime],
      ['Post-processing', (s) => s.statuses.postprocessing],
      ['Storage (first indicator)', firstStorage],
      ['Network processor (first)', firstNetwork]
    ];

    const byIndicator = indicators.map(([name, read]) => {
      const counts = { 0: 0, 1: 0, 2: 0, 3: 0, unknown: 0 };
      for (const s of checked) {
        const code = read(s);
        counts[code === null || code === undefined ? 'unknown' : code]++;
      }
      return { name, counts, total: checked.length };
    });

    const receivers = {};
    for (const s of checked) {
      const key = s.receiver || 'Unspecified';
      receivers[key] = (receivers[key] || 0) + 1;
    }

    return { stationCount: checked.length, byIndicator, receivers };
  }

  // Keep only simple values (string/number/bool) and at most 25 keys.
  function safeProperties(input) {
    const out = {};
    if (!input || typeof input !== 'object' || Array.isArray(input)) return out;

    for (const [k, v] of Object.entries(input).slice(0, 25)) {
      const key = text(k, 48);
      if (!key || BLOCKED_KEYS.includes(key)) continue;
      if (typeof v === 'string') out[key] = text(v, 256);
      else if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
      else if (typeof v === 'boolean') out[key] = v;
    }
    return out;
  }

  function vertexCount(g) {
    if (g.type === 'Point') return 1;
    if (g.type === 'LineString') return g.coordinates.length;
    return g.coordinates[0].length;
  }

  function validateFeatures(input) {
    if (!Array.isArray(input) || input.length > MAX_LAYER_FEATURES) {
      throw new Error('Too many features in this layer (maximum 10,000).');
    }

    let vertices = 0;
    return input.map((f, i) => {
      if (!f || typeof f !== 'object') throw new Error(`Invalid feature on row ${i + 1}.`);
      const g = geometry(f.geometry);
      vertices += vertexCount(g);
      if (vertices > MAX_TOTAL_VERTICES) throw new Error('Maximum 100,000 vertices per layer exceeded.');
      return { type: 'Feature', geometry: g, properties: safeProperties(f.properties) };
    });
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function layerSource(input) {
    const src = input.source;
    // older saves put "[SAMPLE n/total]" in the layer name instead of source metadata
    const legacySample = /\[SAMPLE\s+(\d+)\/(\d+)\]/i.exec(input.name || '');

    let totalValid;
    if (Number.isSafeInteger(src?.totalValid) && src.totalValid >= 0) totalValid = src.totalValid;
    else if (legacySample) totalValid = Number(legacySample[2]);
    else totalValid = (input.features || []).length;

    const originalCrs = typeof src?.originalCrs === 'string' && ['EPSG:4326', 'EPSG:3857'].includes(src.originalCrs)
      ? src.originalCrs
      : 'EPSG:4326';

    const importedAt = typeof src?.importedAt === 'string' && Number.isFinite(Date.parse(src.importedAt))
      ? new Date(src.importedAt).toISOString()
      : '';

    return {
      totalValid,
      sampled: src?.sampled === true || !!legacySample,
      aggregated: src?.aggregated === true,
      gridDegrees: Number.isFinite(src?.gridDegrees) ? src.gridDegrees : null,
      crs: 'EPSG:4326',
      originalCrs,
      filename: text(src?.filename || '', 120),
      importedAt
    };
  }

  function layerStyle(style) {
    const labelColumn = text(typeof style.labelColumn === 'string' ? style.labelColumn : '', 48);
    const color = typeof style.color === 'string' && /^#[0-9a-f]{6}$/i.test(style.color) ? style.color : '#0c8276';
    const opacityOk = typeof style.opacity === 'number' && Number.isFinite(style.opacity);

    return {
      color,
      width: Number.isInteger(style.width) ? clamp(style.width, 1, 10) : 3,
      opacity: opacityOk ? clamp(style.opacity, 0.1, 1) : 0.85,
      marker: MARKER_SHAPES.includes(style.marker) ? style.marker : 'circle',
      markerSize: Number.isFinite(style.markerSize) ? Math.min(19, Math.max(4, Math.round(style.markerSize))) : 9,
      showLabels: style.showLabels === true && !!labelColumn,
      statusColumn: text(typeof style.statusColumn === 'string' ? style.statusColumn : '', 48),
      labelColumn,
      labelSize: Number.isFinite(style.labelSize) ? Math.min(18, Math.max(9, Math.round(style.labelSize))) : 12
    };
  }

  function layerSafe(input) {
    if (!input || typeof input !== 'object' || !/^[a-zA-Z0-9_-]{1,60}$/.test(input.id || '')) {
      throw new Error('Invalid layer identifier.');
    }
    return {
      id: input.id,
      name: text(input.name, 80) || 'Untitled layer',
      visible: input.visible !== false,
      cluster: input.cluster === true,
      // keep the sampled/total numbers so saved workspaces and exports stay honest
      source: layerSource(input),
      filter: text(input.filter || '', 90),
      style: layerStyle(input.style || {}),
      features: validateFeatures(input.features || [])
    };
  }

  function workspaceSafe(input) {
    if (!input || input.version !== 2 || !Array.isArray(input.layers) || input.layers.length > MAX_LAYERS) {
      throw new Error('Unsupported workspace file.');
    }

    const layers = input.layers.map(layerSafe);
    const ids = layers.map((l) => l.id);
    if (new Set(ids).size !== ids.length) throw new Error('Workspace has duplicated layer identifiers.');

    const total = layers.reduce((n, l) => n + l.features.length, 0);
    if (total > MAX_WORKSPACE_FEATURES) throw new Error('Workspace exceeds 30,000 features.');

    return {
      version: 2,
      layers,
      modifiedAt: typeof input.modifiedAt === 'string' ? input.modifiedAt.slice(0, 30) : new Date().toISOString()
    };
  }

  // Small in-memory CSV parser (the big streaming one lives in large-import.js).
  function parseCSV(csv, delimiter = null) {
    if (typeof csv !== 'string' || csv.length > 5000000) throw new Error('CSV file too large (5 MB maximum).');

    const src = csv.replace(/^﻿/, '');
    const firstLine = src.split(/\r?\n/, 1)[0] || '';
    const guessDelimiter = () => [',', ';', '\t']
      .map((d) => ({ d, count: firstLine.split(d).length }))
      .sort((a, b) => b.count - a.count)[0].d;

    const sep = delimiter || guessDelimiter();
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];

      if (quoted) {
        if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === sep) {
        row.push(cell);
        cell = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && src[i + 1] === '\n') i++;
        row.push(cell);
        cell = '';
        if (row.some((x) => x.trim())) rows.push(row);
        row = [];
        if (rows.length > 4000) throw new Error('CSV has too many rows (max 4000).');
      } else {
        cell += ch;
      }

      if (cell.length > 10000) throw new Error('CSV cell exceeds 10000 characters.');
    }

    if (quoted) throw new Error('Unterminated quoted CSV field.');
    row.push(cell);
    if (row.some((x) => x.trim())) rows.push(row);
    return rows;
  }

  // Turn table rows into features. For lines/polygons, rows are grouped by
  // the group column and ordered by the order column.
  function rowsToFeatures(rows, config) {
    if (!Array.isArray(rows) || rows.length < 2) throw new Error('Import requires a header and data rows.');

    const headers = rows[0].map((x) => String(x ?? '').trim());
    const col = (name) => headers.indexOf(name);
    const latIdx = col(config.lat);
    const lonIdx = col(config.lon);
    const nameIdx = config.name ? col(config.name) : -1;
    const groupIdx = col(config.group);
    const orderIdx = col(config.order);

    if (latIdx < 0 || lonIdx < 0 || latIdx === lonIdx) throw new Error('Select different latitude and longitude columns.');

    const kind = config.geometry || 'Point';
    if (!['Point', 'LineString', 'Polygon'].includes(kind)) throw new Error('Invalid geometry choice.');

    const groups = new Map();
    const badRows = [];

    for (let i = 1; i < rows.length; i++) {
      const row = rows[i];
      if (!row || row.every((v) => String(v ?? '').trim() === '')) continue;

      const latText = String(row[latIdx] ?? '').trim();
      const lonText = String(row[lonIdx] ?? '').trim();
      const lat = Number(latText);
      const lon = Number(lonText);
      if (!latText || !lonText || !coordinate([lon, lat])) {
        badRows.push(i + 1);
        continue;
      }

      let group;
      if (kind === 'Point') group = String(i);
      else if (groupIdx < 0) group = 'All';
      else group = text(String(row[groupIdx] ?? 'All'), 80) || 'All';

      const label = nameIdx < 0 ? '' : text(String(row[nameIdx] ?? ''), 80);
      const order = orderIdx < 0 ? i : Number(row[orderIdx]);

      // keep up to 24 of the original columns (station IDs, categories, ...)
      const props = {};
      for (let j = 0; j < headers.length && Object.keys(props).length < 24; j++) {
        const key = text(headers[j], 48);
        if (!key || BLOCKED_KEYS.includes(key) || Object.hasOwn(props, key)) continue;
        const v = row[j];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v === 'number' && Number.isFinite(v)) props[key] = v;
        else if (typeof v === 'boolean') props[key] = v;
        else props[key] = text(String(v), 256);
      }

      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push({
        point: [lon, lat],
        label,
        order: Number.isFinite(order) ? order : i,
        row: i,
        props
      });
    }

    if (badRows.length) {
      const more = badRows.length > 8 ? '…' : '';
      throw new Error(`Invalid or missing coordinates in row(s): ${badRows.slice(0, 8).join(', ')}${more}.`);
    }

    const features = [];
    for (const [group, items] of groups) {
      items.sort((a, b) => a.order - b.order || a.row - b.row);
      const points = items.map((item) => item.point);

      let geom;
      if (kind === 'Point') geom = { type: kind, coordinates: points[0] };
      else if (kind === 'LineString') geom = { type: kind, coordinates: points };
      else geom = { type: kind, coordinates: [[...points, points[0]]] };

      const props = { ...items[0].props };
      if (nameIdx >= 0 && items[0].label && !Object.hasOwn(props, 'name')) props.name = items[0].label;
      if (kind !== 'Point') {
        props.toolkit_group = group;
        props.toolkit_vertices = points.length;
      }
      // Note: we never invent a label (row number etc). The map uses style.labelColumn.
      features.push({ type: 'Feature', geometry: geom, properties: props });
    }

    return validateFeatures(features);
  }

  function ringOrPoints(g) {
    if (g.type === 'Point') return [g.coordinates];
    if (g.type === 'LineString') return g.coordinates;
    return g.coordinates[0];
  }

  function layerGeoJSON(layers) {
    return {
      type: 'FeatureCollection',
      features: layers.flatMap((l) => l.features.map((f) => ({
        type: 'Feature',
        geometry: geometry(f.geometry),
        properties: { ...safeProperties(f.properties), toolkit_layer: l.name, toolkit_layer_id: l.id }
      })))
    };
  }

  function layerCSV(layers) {
    const rows = [['layer', 'name', 'geometry_type', 'vertex_order', 'longitude_deg', 'latitude_deg']];
    for (const l of layers) {
      for (const f of l.features) {
        const g = geometry(f.geometry);
        for (const [i, p] of ringOrPoints(g).entries()) {
          rows.push([l.name, f.properties.name || '', g.type, i + 1, p[0], p[1]]);
        }
      }
    }
    return toCSV(rows);
  }

  function xml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function layerKML(layers) {
    const coords = (pts) => pts.map((p) => `${p[0]},${p[1]}`).join(' ');
    const out = ['<?xml version="1.0" encoding="UTF-8"?>', '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>'];

    for (const l of layers) {
      out.push(`<Folder><name>${xml(l.name)}</name>`);
      for (const f of l.features) {
        const g = geometry(f.geometry);
        let geom;
        if (g.type === 'Point') {
          geom = `<Point><coordinates>${coords([g.coordinates])}</coordinates></Point>`;
        } else if (g.type === 'LineString') {
          geom = `<LineString><coordinates>${coords(g.coordinates)}</coordinates></LineString>`;
        } else {
          geom = `<Polygon><outerBoundaryIs><LinearRing><coordinates>${coords(g.coordinates[0])}</coordinates></LinearRing></outerBoundaryIs></Polygon>`;
        }
        out.push(`<Placemark><name>${xml(f.properties.name || g.type)}</name>${geom}</Placemark>`);
      }
      out.push('</Folder>');
    }

    out.push('</Document></kml>');
    return out.join('');
  }

  function healthReportSheets(list, capturedAt) {
    const checked = stations(list);
    const summary = healthSummary(checked);

    const summaryRows = [
      ['GNSS CORS health summary', 'Captured at UTC', capturedAt],
      ['1 = Active; 2 = Communication / Latency Issues; 3 = No data received; 0 = unspecified; missing = not provided'],
      ['Indicator', 'Code 0 (unspecified)', 'Active (1)', 'Communication / Latency Issues (2)', 'No data received (3)', 'Unknown / missing', 'Total stations']
    ];
    for (const e of summary.byIndicator) {
      summaryRows.push([e.name, e.counts[0], e.counts[1], e.counts[2], e.counts[3], e.counts.unknown, e.total]);
    }

    const detailRows = [[
      'Station', 'Name', 'Latitude', 'Longitude', 'Height as reported', 'Receiver',
      'Sensor health code', 'Sensor status', 'Real-time code', 'Real-time status',
      'Post-processing code', 'Post-processing status', 'Storage code (first)', 'Storage status (first)',
      'Network code (first)', 'Network status (first)', 'Captured UTC'
    ]];
    for (const s of checked) {
      const sensor = sensorCode(s);
      detailRows.push([
        s.code, s.name, s.lat, s.lon, s.height, s.receiver,
        sensor, healthLabel(sensor),
        s.statuses.realTime, healthLabel(s.statuses.realTime),
        s.statuses.postprocessing, healthLabel(s.statuses.postprocessing),
        firstStorage(s), healthLabel(firstStorage(s)),
        firstNetwork(s), healthLabel(firstNetwork(s)),
        capturedAt
      ]);
    }

    const receiverRows = [
      ['Receiver', 'Station count'],
      ...Object.entries(summary.receivers).sort((a, b) => b[1] - a[1])
    ];

    return [
      { name: 'Health Summary', rows: summaryRows },
      { name: 'Stations', rows: detailRows },
      { name: 'Receiver Types', rows: receiverRows }
    ];
  }

  function lengthLabel(m) {
    if (m >= 1000) return (m / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 }) + ' km';
    return m.toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' m';
  }

  function areaLabel(m2) {
    if (m2 >= 1e6) return (m2 / 1e6).toLocaleString(undefined, { maximumFractionDigits: 3 }) + ' km²';
    return m2.toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' m²';
  }

  const api = Object.freeze({
    R,
    MAX_STATIONS,
    MAX_VERTICES,
    MAX_FEATURES,
    MAX_LAYERS,
    MAX_LAYER_FEATURES,
    MARKER_SHAPES,
    coordinate,
    stations,
    geometry,
    metrics,
    distance,
    nearest,
    csvCell,
    stationCSV,
    stationGeoJSON,
    drawingsGeoJSON,
    lengthLabel,
    areaLabel,
    healthSummary,
    healthLabel,
    validateFeatures,
    layerSafe,
    workspaceSafe,
    parseCSV,
    rowsToFeatures,
    layerGeoJSON,
    layerCSV,
    layerKML,
    healthReportSheets
  });

  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.GnssCorsCore = api;
})();
