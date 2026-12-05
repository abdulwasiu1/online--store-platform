// legend stuff for the little legend box on the map
// just data here (no DOM). we dont try to guess sensormap's own pin colours
(() => {
  "use strict";

  let STATUS_COLORS = Object.freeze({ 0: "#81929d", 1: '#1e9366', 2: '#e3a42b', 3: "#d64c57" });
  const STATUS_LABELS = Object.freeze({
    0: 'Unspecified',
    1: "Active",
    2: "Communication / latency",
    3: 'No data received'
  });

  const fmtCount = (n) => Number(n || 0).toLocaleString('en-US');
  const okColour = (color) => (/^#[0-9a-f]{6}$/i.test(String(color || '')) ? color : '#1376b4');

  function iso_or_blank(raw){
    let d = new Date(raw || '');
    return Number.isFinite(d.getTime()) ? d.toISOString() : '';
  }

  function hasTerm(feature, term) {
    return Object.values(feature.properties || {}).some((v) => String(v ?? '').toLowerCase().includes(term));
  }

  function IsCode(code) {
    return code !== '' && code !== undefined && code !== null && [0, 1,2, 3].includes(Number(code));
  }

  function layerInfo_(layer, zoom) {
    let allF = Array.isArray(layer?.features) ? layer.features : [];
    const term = String(layer?.filter || "").trim().toLowerCase();
    const shown = term ? allF.filter((f) => hasTerm(f, term)) : allF;

    const types = { Point: 0, LineString: 0, Polygon: 0 };
    for (const f of shown) {
      if (Object.hasOwn(types, f?.geometry?.type)) types[f.geometry.type]++;
    }

    const style = layer?.style || {};
    let statusCounts = { 0: 0, 1: 0, 2: 0, 3: 0, unknown: 0 };
    if (style.statusColumn) {
      for (let f of shown) {
        const code = f.properties?.[style.statusColumn];
        if (IsCode(code)) statusCounts[Number(code)]++;
        else statusCounts.unknown++;
      }
    }

    // same rule as clusterPoints in bridge.js, keep them in sync
    let clusterIt = layer?.cluster === true &&
      shown.length > 150 &&
      types.Point === shown.length &&
      Number.isFinite(zoom) && zoom <= 13;

    const src = layer?.source || {};
    return {
      name: String(layer.name || 'Untitled layer').slice(0, 80),
      color: okColour(style.color),
      marker: String(style.marker || 'circle'),
      opacity: Number.isFinite(style.opacity) ? Math.max(0.1, Math.min(1,style.opacity)) : 0.9,
      types,
      count: shown.length,
      total: allF.length,
      sampled: src.sampled === true,
      aggregated: src.aggregated === true,
      totalValid: Number.isSafeInteger(src.totalValid) ? src.totalValid : allF.length,
      crs: String(src.originalCrs || src.crs || 'EPSG:4326').slice(0, 28),
      cluster: clusterIt,
      statusColumn: String(style.statusColumn || ''),
      statusCounts,
      importedAt: iso_or_blank(src.importedAt),
      sourceName: String(src.filename || "User-imported layer").slice(0, 80)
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
    const LayerList = [];
    for(const layer of layers) {
      if(layer?.visible === false) continue;
      LayerList.push(layerInfo_(layer,zoom));
    }

    const counts = { 0: 0, 1: 0, 2: 0,3: 0, unknown: 0 };
    for(const s of stations){
      let code = s?.statuses?.sensor ?? s?.health;
      if (Number.isInteger(code) && code >= 0 && code <= 3) counts[code]++;
      else counts.unknown++;
    }

    const dTypes = { Point: 0, LineString: 0, Polygon: 0 };
    if (drawingVisible) {
      for(const d of drawings){
        if (Object.hasOwn(dTypes, d?.geometry?.type)) dTypes[d.geometry.type]++;
      }
    }

    return {
      native: {
        stationCount: stations.length,
        counts,
        capturedAt: iso_or_blank(capturedAt),
        pinColorsKnown: false
      },
      layers: LayerList,
      drawings: {
        visible: drawingVisible,
        total: drawingVisible ? drawings.length : 0,
        types: dTypes,
        color: okColour(drawingStyle.color || '#087e70')
      },
      clustering: {
        color: '#064d57',
        label: 'Numbers inside dark teal circles show grouped imported points',
        active: LayerList.some((l) => l.cluster)
      },
      statusColors: STATUS_COLORS,
      statusLabels: STATUS_LABELS
    };
  }

  let api = Object.freeze({ build,STATUS_COLORS, STATUS_LABELS, formatCount: fmtCount });
  globalThis.GnssCorsLegend = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
