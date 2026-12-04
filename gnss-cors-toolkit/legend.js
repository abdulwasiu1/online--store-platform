// Legend data for the on-map legend panel.
// Pure data, no DOM and no network. We deliberately don't guess SensorMap's own pin colours.
(() => {
  'use strict';

  const STATUS_COLORS = Object.freeze({ 0: '#81929d', 1: '#1e9366', 2: '#e3a42b', 3: '#d64c57' });
  const STATUS_LABELS = Object.freeze({
    0: 'Unspecified',
    1: 'Active',
    2: 'Communication / latency',
    3: 'No data received'
  });

  const formatCount = (n) => Number(n || 0).toLocaleString('en-US');
  const validColor = (color) => (/^#[0-9a-f]{6}$/i.test(String(color || '')) ? color : '#1376b4');

  function isoOrEmpty(raw) {
    const d = new Date(raw || '');
    return Number.isFinite(d.getTime()) ? d.toISOString() : '';
  }

  function matchesFilter(feature, term) {
    return Object.values(feature.properties || {}).some((v) => String(v ?? '').toLowerCase().includes(term));
  }

  function isStatusCode(code) {
    return code !== '' && code !== undefined && code !== null && [0, 1, 2, 3].includes(Number(code));
  }

  function describeLayer(layer, zoom) {
    const allFeatures = Array.isArray(layer?.features) ? layer.features : [];
    const term = String(layer?.filter || '').trim().toLowerCase();
    const shown = term ? allFeatures.filter((f) => matchesFilter(f, term)) : allFeatures;

    const types = { Point: 0, LineString: 0, Polygon: 0 };
    for (const f of shown) {
      if (Object.hasOwn(types, f?.geometry?.type)) types[f.geometry.type]++;
    }

    const style = layer?.style || {};
    const statusCounts = { 0: 0, 1: 0, 2: 0, 3: 0, unknown: 0 };
    if (style.statusColumn) {
      for (const f of shown) {
        const code = f.properties?.[style.statusColumn];
        if (isStatusCode(code)) statusCounts[Number(code)]++;
        else statusCounts.unknown++;
      }
    }

    // mirrors the clustering rule in bridge.js
    const willCluster = layer?.cluster === true &&
      shown.length > 150 &&
      types.Point === shown.length &&
      Number.isFinite(zoom) && zoom <= 13;

    const src = layer?.source || {};
    return {
      name: String(layer.name || 'Untitled layer').slice(0, 80),
      color: validColor(style.color),
      marker: String(style.marker || 'circle'),
      opacity: Number.isFinite(style.opacity) ? Math.max(0.1, Math.min(1, style.opacity)) : 0.9,
      types,
      count: shown.length,
      total: allFeatures.length,
      sampled: src.sampled === true,
      aggregated: src.aggregated === true,
      totalValid: Number.isSafeInteger(src.totalValid) ? src.totalValid : allFeatures.length,
      crs: String(src.originalCrs || src.crs || 'EPSG:4326').slice(0, 28),
      cluster: willCluster,
      statusColumn: String(style.statusColumn || ''),
      statusCounts,
      importedAt: isoOrEmpty(src.importedAt),
      sourceName: String(src.filename || 'User-imported layer').slice(0, 80)
    };
  }

  function build({
    layers = [],
    drawings = [],
    drawingVisible = true,
    drawingStyle = {},
    stations = [],
    capturedAt = '',
    zoom = null
  } = {}) {
    const layerInfo = [];
    for (const layer of layers) {
      if (layer?.visible === false) continue;
      layerInfo.push(describeLayer(layer, zoom));
    }

    const counts = { 0: 0, 1: 0, 2: 0, 3: 0, unknown: 0 };
    for (const s of stations) {
      const code = s?.statuses?.sensor ?? s?.health;
      if (Number.isInteger(code) && code >= 0 && code <= 3) counts[code]++;
      else counts.unknown++;
    }

    const drawTypes = { Point: 0, LineString: 0, Polygon: 0 };
    if (drawingVisible) {
      for (const d of drawings) {
        if (Object.hasOwn(drawTypes, d?.geometry?.type)) drawTypes[d.geometry.type]++;
      }
    }

    return {
      native: {
        stationCount: stations.length,
        counts,
        capturedAt: isoOrEmpty(capturedAt),
        pinColorsKnown: false
      },
      layers: layerInfo,
      drawings: {
        visible: drawingVisible,
        total: drawingVisible ? drawings.length : 0,
        types: drawTypes,
        color: validColor(drawingStyle.color || '#087e70')
      },
      clustering: {
        color: '#064d57',
        label: 'Numbers inside dark teal circles show grouped imported points',
        active: layerInfo.some((l) => l.cluster)
      },
      statusColors: STATUS_COLORS,
      statusLabels: STATUS_LABELS
    };
  }

  const api = Object.freeze({ build, STATUS_COLORS, STATUS_LABELS, formatCount });
  globalThis.GnssCorsLegend = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
