// Spatial helpers for the GNSS CORS toolkit. Everything runs locally.
// Inputs are EPSG:4326 lon/lat and distances are spherical estimates - not survey-grade.
// Clustering here is only for display; features keep their real positions.
(() => {
  'use strict';

  const Core = globalThis.GnssCorsCore || (typeof module === 'object' ? require('./core.js') : null);

  const RAD = Math.PI / 180;
  const R = 6371008.8;
  const EPS = 1e-11;

  const valid = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) &&
    Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;

  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

  // Ray casting. Points on the edge count as inside.
  function pointInPolygon(p, ring) {
    if (!valid(p) || !Array.isArray(ring) || ring.length < 4) return false;

    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i];
      const b = ring[j];
      if (!valid(a) || !valid(b)) return false;

      const c = (p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0]);
      const onEdge = Math.abs(c) < EPS &&
        p[0] >= Math.min(a[0], b[0]) - EPS && p[0] <= Math.max(a[0], b[0]) + EPS &&
        p[1] >= Math.min(a[1], b[1]) - EPS && p[1] <= Math.max(a[1], b[1]) + EPS;
      if (onEdge) return true;

      if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) {
        inside = !inside;
      }
    }
    return inside;
  }

  // local equirectangular projection around ref, in metres
  function toLocalMeters(p, ref) {
    return [
      (p[0] - ref[0]) * RAD * R * Math.cos(ref[1] * RAD),
      (p[1] - ref[1]) * RAD * R
    ];
  }

  function distanceToSegment(p, a, b) {
    const v = toLocalMeters(a, p);
    const w = toLocalMeters(b, p);
    const dot = v[0] * w[0] + v[1] * w[1];
    const vv = v[0] * v[0] + v[1] * v[1];
    const ww = w[0] * w[0] + w[1] * w[1];

    let t = 0;
    if (ww + vv - 2 * dot > 0) t = Math.max(0, Math.min(1, (vv - dot) / (vv + ww - 2 * dot)));

    const dx = v[0] + t * (w[0] - v[0]);
    const dy = v[1] + t * (w[1] - v[1]);
    return Math.hypot(dx, dy);
  }

  function distanceToGeometry(p, g) {
    if (!valid(p) || !g) throw Error('Invalid selection point or geometry.');
    if (g.type === 'Point') return Core.distance(p, g.coordinates);
    if (g.type === 'Polygon' && pointInPolygon(p, g.coordinates[0])) return 0;

    let coords = null;
    if (g.type === 'Polygon') coords = g.coordinates[0];
    else if (g.type === 'LineString') coords = g.coordinates;
    if (!coords || coords.length < 2) throw Error('Unsupported geometry type.');

    let min = Infinity;
    for (let i = 1; i < coords.length; i++) min = Math.min(min, distanceToSegment(p, coords[i - 1], coords[i]));
    return min;
  }

  const segmentsOf = (pts) => pts.slice(1).map((p, i) => [pts[i], p]);

  // true if g is inside or partly overlaps the polygon boundary
  function insideBoundary(g, polygon) {
    const ring = polygon?.type === 'Polygon' ? polygon.coordinates?.[0] : null;
    if (!ring) throw Error('Choose a polygon drawing as selection boundary.');
    if (g.type === 'Point') return pointInPolygon(g.coordinates, ring);

    let verts = [];
    if (g.type === 'Polygon') verts = g.coordinates[0];
    else if (g.type === 'LineString') verts = g.coordinates;

    // any vertex of the feature inside the boundary, or any boundary vertex inside the feature
    if (verts.some((p) => pointInPolygon(p, ring))) return true;
    if (g.type === 'Polygon' && ring.some((p) => pointInPolygon(p, g.coordinates[0]))) return true;

    // a line can still cross the polygon without having a vertex inside it
    for (const [a, b] of segmentsOf(verts)) {
      for (const [c, d] of segmentsOf(ring)) {
        if (cross(a, b, c) * cross(a, b, d) < 0 && cross(c, d, a) * cross(c, d, b) < 0) return true;
      }
    }
    return false;
  }

  function withinRadius(g, center, radiusM) {
    if (!Number.isFinite(radiusM) || radiusM <= 0 || radiusM > 100000) return false;
    return distanceToGeometry(center, g) <= radiusM;
  }

  // Circle polygon around a point using the spherical destination formula.
  function bufferPoint(point, radiusM, steps = 72) {
    if (!valid(point) || !Number.isFinite(radiusM) || radiusM < 1 || radiusM > 100000) {
      throw Error('Point buffer radius must be between 1 and 100,000 metres.');
    }

    const lon1 = point[0] * RAD;
    const lat1 = point[1] * RAD;
    const d = radiusM / R;
    const coords = [];

    for (let i = 0; i < steps; i++) {
      const bearing = 2 * Math.PI * i / steps;
      const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(bearing));
      const lon2 = lon1 + Math.atan2(
        Math.sin(bearing) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
      );
      coords.push([((lon2 / RAD + 540) % 360) - 180, lat2 / RAD]);
    }
    coords.push(coords[0].slice());
    return { type: 'Polygon', coordinates: [coords] };
  }

  function selectWithin(features, boundary) {
    const hits = [];
    features.forEach((f, i) => { if (insideBoundary(f.geometry, boundary)) hits.push(i); });
    return hits;
  }

  function selectNear(features, center, radius) {
    const hits = [];
    features.forEach((f, i) => { if (withinRadius(f.geometry, center, radius)) hits.push(i); });
    return hits;
  }

  // Web Mercator tile key for a lon/lat at the given scale (tile count across).
  function tileKey(lon, lat, scale) {
    const clampedLat = Math.max(-85.05, Math.min(85.05, lat));
    const phi = clampedLat * RAD;
    const x = (lon + 180) / 360 * scale;
    const y = (1 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / Math.PI) / 2 * scale;
    return `${Math.floor(x)}:${Math.floor(y)}`;
  }

  // Display-only grouping of points. Never feed this into exports or queries.
  function pointClustering(features, zoom = 8) {
    const scale = 256 * Math.pow(2, Math.max(1, Math.min(18, zoom))) / 64;
    const groups = new Map();
    const out = [];

    for (const f of features) {
      if (f.geometry.type !== 'Point') {
        out.push(f);
        continue;
      }
      const [lon, lat] = f.geometry.coordinates;
      const key = tileKey(lon, lat, scale);
      let group = groups.get(key);
      if (!group) {
        group = { n: 0, lonSum: 0, latSum: 0, first: f };
        groups.set(key, group);
      }
      group.n++;
      group.lonSum += lon;
      group.latSum += lat;
    }

    for (const g of groups.values()) {
      if (g.n === 1) {
        out.push(g.first);
      } else {
        out.push({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [g.lonSum / g.n, g.latSum / g.n] },
          properties: { cluster_count: g.n, clustered: true }
        });
      }
    }
    return out;
  }

  // Basic QC: duplicate positions and duplicate IDs among point features.
  function qc(features) {
    const duplicateCoordinates = [];
    const duplicateIDs = [];
    const positions = new Map();
    const ids = new Map();
    const pointCount = features.filter((f) => f.geometry.type === 'Point').length;

    for (const [i, f] of features.entries()) {
      if (f.geometry.type !== 'Point') continue;

      const key = f.geometry.coordinates.map((v) => v.toFixed(8)).join(',');
      const id = String(f.properties?.id ?? f.properties?.ID ?? f.properties?.station_code ?? '').trim();

      if (positions.has(key)) {
        if (duplicateCoordinates.length < 20) duplicateCoordinates.push([positions.get(key) + 1, i + 1]);
      } else {
        positions.set(key, i);
      }

      if (id) {
        if (ids.has(id)) {
          if (duplicateIDs.length < 20) duplicateIDs.push([ids.get(id) + 1, i + 1]);
        } else {
          ids.set(id, i);
        }
      }
    }

    return {
      total: features.length,
      points: pointCount,
      duplicateCoordinates,
      duplicateIDs,
      distinctPositions: positions.size
    };
  }

  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
  const escapeXML = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

  const safeColor = (c) => (/^#[\da-f]{6}$/i.test(c || '') ? c : '#087e70');

  const REPORT_CSS =
    'body{font:14px Arial,sans-serif;color:#183730;margin:32px auto;max-width:1050px}h1{font-size:23px}' +
    'svg{width:100%;border:1px solid #9ab7b0;background:#fafdfa}p{color:#536960}' +
    '.legend{display:flex;gap:14px;flex-wrap:wrap;margin:12px 0}.legend span{white-space:nowrap;font-size:12px}' +
    '.legend b{width:12px;height:12px;display:inline-block;margin-right:6px}.foot{font-size:11px;margin-top:20px}' +
    '.toolbar{margin:12px 0}button{padding:10px}@page{size:A4 landscape;margin:12mm}' +
    '@media print{.toolbar{display:none}body{margin:0}}';

  // Builds a standalone HTML page with an SVG plot of the visible layers
  // (no basemap), a legend, north arrow and rough scale bar.
  function printableHTML(layers, drawings = [], title = 'GNSS CORS Map Toolkit — Map report') {
    const visibleLayers = layers.filter((l) => l.visible !== false);
    const features = visibleLayers
      .flatMap((l) => l.features.map((f) => ({ layer: l.name, color: l.style?.color || '#087e70', g: f.geometry })))
      .slice(0, 10000);

    const pts = [];
    for (const f of features) {
      if (f.g.type === 'Point') pts.push(f.g.coordinates);
      else if (f.g.type === 'LineString') pts.push(...f.g.coordinates);
      else if (f.g.type === 'Polygon') pts.push(...f.g.coordinates[0]);
    }
    if (!pts.length) throw Error('No visible geographic features to print.');

    let left = Infinity, right = -Infinity, bottom = Infinity, top = -Infinity;
    for (const [lon, lat] of pts) {
      left = Math.min(left, lon);
      right = Math.max(right, lon);
      bottom = Math.min(bottom, lat);
      top = Math.max(top, lat);
    }

    // pad the extent and fit it to a 1.4 aspect ratio
    const midLat = (top + bottom) / 2;
    const aspect = Math.max(0.1, Math.cos(midLat * RAD));
    const midX = (right + left) / 2;
    const midY = (top + bottom) / 2;
    let w = Math.max(0.002, right - left) * 1.16;
    let h = Math.max(0.002, top - bottom) * 1.16;
    if (w * aspect / h > 1.40) h = w * aspect / 1.40;
    else w = h * 1.4 / aspect;

    left = midX - w / 2;
    right = midX + w / 2;
    bottom = midY - h / 2;
    top = midY + h / 2;

    const toPx = (p) => [(p[0] - left) / (right - left) * 980, (top - p[1]) / (top - bottom) * 680];

    let shapes = '';
    for (const f of features) {
      const color = /^#[a-f0-9]{6}$/i.test(f.color) ? f.color : '#087e70';
      if (f.g.type === 'Point') {
        const [x, y] = toPx(f.g.coordinates);
        shapes += `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="3" fill="${color}"/>`;
        continue;
      }
      const isPolygon = f.g.type === 'Polygon';
      const coords = isPolygon ? f.g.coordinates[0] : f.g.coordinates;
      const path = coords.map((p, i) => {
        const [x, y] = toPx(p);
        return `${i ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`;
      }).join(' ');
      shapes += `<path d="${path}${isPolygon ? ' Z' : ''}" fill="${isPolygon ? color : 'none'}" ` +
        `fill-opacity="${isPolygon ? 0.12 : 0}" stroke="${color}" stroke-width="1.8"/>`;
    }

    // scale bar: about 250px wide, rounded down to 1/2/5... x 10^n metres
    const displayWidthM = (right - left) * 111195 * aspect;
    const scaleMeters = displayWidthM * 250 / 980;
    const magnitude = Math.pow(10, Math.floor(Math.log10(scaleMeters)));
    const barMeters = Math.max(1, Math.floor(scaleMeters / magnitude)) * magnitude;
    const barPx = 980 * barMeters / displayWidthM;
    const barLabel = barMeters >= 1000 ? (barMeters / 1000).toFixed(1) + ' km' : barMeters + ' m';

    const legend = visibleLayers
      .map((l) => `<span><b style="background:${safeColor(l.style?.color)}"></b>${escapeXML(l.name)} (${l.features.length})</span>`)
      .join('');

    const svg =
      '<svg viewBox="0 0 980 680" role="img" aria-label="Standalone GIS feature plot without base map">' +
      shapes +
      '<text x="930" y="40" font-size="22" fill="#173d37">N ↑</text>' +
      `<path d="M32 640 h${barPx.toFixed(1)}" stroke="#111" stroke-width="4"/>` +
      `<path d="M32 632 v16 M${(32 + barPx).toFixed(1)} 632 v16" stroke="#111" stroke-width="2"/>` +
      `<text x="32" y="627" font-size="14">${barLabel} approximately</text>` +
      '</svg>';

    const footer =
      'Standalone feature plot, without underlying web-map tiles. WGS 84 geographic input assumed for geographic display. ' +
      'Scale approximated at mid-latitude; not survey-grade. ' +
      `Drawings: ${drawings.length}. Source CRS/epoch and coordinate accuracy must be independently verified. ` +
      'Independent tool, not endorsed by GEOSA. Developed by Abdulwasiu Salawu.';

    return '<!doctype html><html><head><meta charset="utf-8">' +
      `<title>${escapeXML(title)}</title><style>${REPORT_CSS}</style></head><body>` +
      '<div class="toolbar"><button onclick="window.print()">Print / Save as PDF</button></div>' +
      `<h1>${escapeXML(title)}</h1>` +
      `<p>Generated ${new Date().toISOString().slice(0, 19)} UTC | ${features.length.toLocaleString()} visible features</p>` +
      svg +
      `<div class="legend">${legend}</div>` +
      `<p class="foot">${footer}</p>` +
      '</body></html>';
  }

  const api = {
    pointInPolygon,
    distanceToGeometry,
    insideBoundary,
    withinRadius,
    bufferPoint,
    selectWithin,
    selectNear,
    pointClustering,
    qc,
    printableHTML
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.GnssCorsSpatial = Object.freeze(api);
})();
