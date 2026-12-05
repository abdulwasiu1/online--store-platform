// this runs in the PAGE world so we can get at sensormap's OpenLayers 2 map object
// talks to content.js with postMessage. no network
(() => {
  "use strict";

  // any site, as long as the page path ends with /Map/SensorMap.aspx
  if (!/^https?:$/.test(location.protocol) ||
      !location.pathname.toLowerCase().endsWith("/map/sensormap.aspx") ||
      window.top !== window){
    return;
  }
  if(window.__gnssCorsBridgeInstalled) return;
  window.__gnssCorsBridgeInstalled = true;

  const CHANNEL = 'gnss-cors-toolkit-v2';
  let ORIGIN = location.origin;
  const PROJS = ['EPSG:3857',"EPSG:900913", 'EPSG:4326'];
  const MODES = ['browse', 'line', 'polygon', 'point', 'nearest'];
  const Markers = ['circle', 'square', 'diamond', "triangle",'star', 'cross'];
  const statusCols = { 1: '#1e9366', 2: '#e3a42b', 3: "#d64c57", 0: '#81929d' };

  let MAX_DRAW = 200;
  let MAX_DRAW_VERTS = 20000;

  let map = null;
  let OL = null;
  let drawLyr = null;
  let controls = {};
  let mode = "browse";
  let seq = 0;
  let hadSelect = false;
  let zoomHooked = false;

  const done_ = []; // { id, feature, vertices }
  const importedLayers = new Map(); // layer id -> { layer, original }
  const selections = new Map(); // layer id -> Set of feature indexes

  const zoomNow = () => Math.round(map?.getZoom?.() || 8);

  function send(type, payload = {}) {
    window.postMessage({ channel: CHANNEL, direction: "to-ui",type, ...payload }, ORIGIN);
  }

  const okCoord = (p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) &&
    Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90;
  let hc = (v) => (Number.isInteger(v) && v >= 0 && v <= 3 ? v : null);
  let hcList = (v) => (Array.isArray(v) ? v.slice(0, 12).map((x) => hc(x?.Health)) : []);

  let WGS = () => new OL.Projection('EPSG:4326');

  function isOurs(layer){
    if(layer === drawLyr) return true;
    for(const entry of importedLayers.values()) if (entry.layer === layer) return true;
    return false;
  }

  // read the station markers off the map vector layers
  function getStations(){
    let result = [];
    const seen = new Set();

    for(const layer of map.layers) {
      if(isOurs(layer) || !Array.isArray(layer.features)) continue;

      for(let feature of layer.features.slice(0, 1000)){
        let s = feature.stationMarkerInfo;
        if (!s || !/^[A-Za-z0-9_-]{1,24}$/.test(s.StationCode) ||
            !okCoord([s.Longitude, s.Latitude]) || seen.has(s.StationCode)) {
          continue;
        }
        seen.add(s.StationCode);

        const h = s.HealthInfoObject || {};
        result.push({
          code: s.StationCode,
          name: typeof s.StationName === "string" ? s.StationName.slice(0, 100) : '',
          lon: s.Longitude,
          lat: s.Latitude,
          height: Number.isFinite(s.Height) ? s.Height : null,
          receiver: typeof s.SensorType === 'string' ? s.SensorType.slice(0,100) : '',
          health: hc(h.SensorHealth?.Health),
          statuses: {
            sensor: hc(h.SensorHealth?.Health),
            realTime: hc(h.SensorHealthCombinedRealTime?.Health),
            postprocessing: hc(h.SensorHealthCombinedPostprocessing?.Health),
            storage: hcList(h.SensorHealthsInStorage),
            network: hcList(h.SensorHealthsNetworkProcessor)
          }
        });
        if (result.length >= 1000) return result;
      }
    }
    return result;
  }

  function drawStyle(style = {},labelKey = "name"){
    let color = typeof style.color === 'string' && /^#[0-9a-f]{6}$/i.test(style.color) ? style.color : '#0c8276';
    const width = Number.isInteger(style.width) ? Math.max(1,Math.min(style.width, 10)) : 3;
    const opacity = Number.isFinite(style.opacity) ? Math.min(1, Math.max(0.1, style.opacity)) : 0.85;

    return new OL.StyleMap(new OL.Style({
      strokeColor: color,
      strokeWidth: width,
      strokeOpacity: opacity,
      fillColor: color,
      fillOpacity: Math.min(0.4, opacity * 0.26),
      pointRadius: Math.max(5, width + 3),
      label: '${' + labelKey + "}",
      fontColor: '#203d3b',
      fontSize: '11px',
      fontWeight: "bold",
      labelOutlineColor: '#ffffff',
      labelOutlineWidth: 3
    }));
  }

  function OnZoomEnd() {
    for(let entry of importedLayers.values()){
      if (entry.original?.cluster) renderLayer(entry.original, entry);
    }
    send('mapZoom', { zoom: zoomNow() });
  }

  // make our drawing layer + controls once the map is there
  function initialize() {
    if(map && map === window.map && drawLyr && drawLyr.map) return true;

    let M = window.map;
    let O = window.OpenLayers;
    if(!M || !O?.Control?.DrawFeature || !Array.isArray(M.layers) ||
        typeof M.getProjectionObject !== 'function') {
      return false;
    }
    if(!PROJS.includes(M.getProjectionObject().getCode())) {
      send('error', { message: 'Unsupported projection.' });
      return false;
    }

    OL = O;
    map = M;
    drawLyr = new OL.Layer.Vector('GNSS CORS Toolkit · Drawings', {
      displayInLayerSwitcher: false,
      styleMap: drawStyle({ color: "#087e70" }, 'label')
    });
    map.addLayer(drawLyr);

    const handlers = [
      ["line", OL.Handler.Path],
      ['polygon', OL.Handler.Polygon],
      ['point', OL.Handler.Point],
      ['nearest', OL.Handler.Point]
    ];
    for(let [name, handler] of handlers) {
      controls[name] = new OL.Control.DrawFeature(drawLyr, handler,{
        featureAdded: (f) => finish(f),
        handlerOptions: { freehand: false, freehandToggle: null, stopDown: true }
      });
      map.addControl(controls[name]);
    }

    if(!zoomHooked){
      map.events.register('zoomend', null, OnZoomEnd);
      zoomHooked = true;
    }
    return true;
  }

  // lon/lat geom -> OL geom in map projection
  function toOl(g) {
    let toMapPoint = (p) => {
      if (!okCoord(p)) throw new Error('Invalid coordinate.');
      return new OL.Geometry.Point(p[0], p[1]).transform(WGS(), map.getProjectionObject());
    };

    if (g?.type === "Point") return toMapPoint(g.coordinates);

    if (g?.type === "LineString" && Array.isArray(g.coordinates) &&
        g.coordinates.length >= 2 && g.coordinates.length <= 1000) {
      return new OL.Geometry.LineString(g.coordinates.map(toMapPoint));
    }

    if (g?.type === "Polygon" && Array.isArray(g.coordinates) && g.coordinates.length === 1 &&
        Array.isArray(g.coordinates[0]) && g.coordinates[0].length >= 4 && g.coordinates[0].length <= 1000) {
      const ring = g.coordinates[0];
      if (ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1]) throw new Error("Invalid polygon ring.");
      return new OL.Geometry.Polygon([new OL.Geometry.LinearRing(ring.map(toMapPoint))]);
    }

    throw new Error('Invalid geometry for rendering.');
  }

  // and back again
  function fromOl(g) {
    const toLonLat = (p) => {
      const q = p.clone().transform(map.getProjectionObject(), WGS());
      return [q.x, q.y];
    };

    switch (g.CLASS_NAME){
      case 'OpenLayers.Geometry.Point':
        return { type: 'Point', coordinates: toLonLat(g) };
      case 'OpenLayers.Geometry.LineString':
        return { type: 'LineString', coordinates: g.components.map(toLonLat) };
      case 'OpenLayers.Geometry.Polygon':
        return { type: "Polygon", coordinates: g.components.map((ring) => ring.components.map(toLonLat)) };
      default:
        throw new Error('Unsupported drawing geometry.');
    }
  }

  function vertsOf(geom) {
    if (geom.type === 'Point') return [geom.coordinates];
    if(geom.type === "Polygon") return geom.coordinates[0];
    return geom.coordinates;
  }

  function setMode(next) {
    if(!MODES.includes(next)) return;

    const previous = mode;
    Object.values(controls).forEach((c) => c.deactivate());

    // give sensormap back its click/select control
    if (previous !== 'browse' && hadSelect && window.m_SelectControl) window.m_SelectControl.activate();

    mode = next;
    if(mode !== 'browse') {
      hadSelect = Boolean(window.m_SelectControl?.active);
      if(hadSelect) window.m_SelectControl.deactivate();
      controls[mode].activate();
    }
    send('mode', { mode });
  }

  function finish(feature,label = '') {
    try {
      const geometry = fromOl(feature.geometry);
      const pts = vertsOf(geometry);
      const usedVertices = done_.reduce((n, x) => n + x.vertices, 0);

      if (done_.length >= MAX_DRAW || pts.length > 1000 ||
          usedVertices + pts.length > MAX_DRAW_VERTS || !pts.every(okCoord)) {
        throw new Error("Drawing limit reached.");
      }

      const id = ++seq;
      feature.attributes = { label: String(id) };
      done_.push({ id, feature,vertices: pts.length });
      drawLyr.drawFeature(feature);

      send('drawing', {
        id,
        geometry,
        label: label || `${geometry.type} ${id}`,
        purpose: mode === 'nearest' ? 'nearest' : 'drawing'
      });
      setTimeout(() => setMode("browse"), 0);
    } catch(e){
      drawLyr.destroyFeatures([feature]);
      send('error', { message: (e.message || 'Invalid drawing.').slice(0, 160) });
    }
  }

  function remove(id) {
    const index = done_.findIndex((x) => x.id === id);
    if(index < 0) return;
    let [item] = done_.splice(index, 1);
    drawLyr.destroyFeatures([item.feature]);
    send('removed', { id });
  }

  function restoreDrawings(rows) {
    if (!Array.isArray(rows) || rows.length > MAX_DRAW) throw new Error('Too many drawings.');

    setMode('browse');
    drawLyr.destroyFeatures();
    done_.length = 0;
    seq = 0;
    let total = 0;

    for(const d of rows) {
      if (!Number.isSafeInteger(d.id) || d.id <= 0 || done_.some((x) => x.id === d.id)) {
        throw new Error('Invalid drawing identifier.');
      }
      let olGeom = toOl(d.geometry);
      let count = vertsOf(d.geometry).length;
      total += count;
      if(total > MAX_DRAW_VERTS) throw new Error("Drawing vertex limit.");

      const feature = new OL.Feature.Vector(olGeom, { label: String(d.id) });
      drawLyr.addFeatures([feature]);
      done_.push({ id: d.id, feature, vertices: count });
      seq = Math.max(seq, d.id);
    }
  }

  function isCode(code) {
    return [0,1, 2, 3].includes(Number(code)) && code !== '' && code !== null && code !== undefined;
  }

  let fontPx = (style) => `${Math.min(18, Math.max(9, Number(style.labelSize) || 12))}px`;

  // OL style for 1 imported feature
  function symbolFor(item,kind, properties){
    const style = item.style || {};
    const size = Math.min(19, Math.max(4, Number(style.markerSize) || 9));
    const baseColor = /^#[0-9a-f]{6}$/i.test(style.color || "") ? style.color : '#1376b4';
    let code = properties?.[style.statusColumn];
    let color = style.statusColumn && isCode(code) ? statusCols[Number(code)] : baseColor;
    const opacity = Number.isFinite(style.opacity) ? Math.min(1, Math.max(0.1,style.opacity)) : 0.9;

    // lines/polygons only get label settings when there is actual text to show
    const label = style.showLabels === true && style.labelColumn
      ? String(properties?.[style.labelColumn] ?? "").trim().slice(0, 78)
      : "";

    const symbol = {
      strokeColor: color,
      strokeWidth: Number(style.width) || 3,
      strokeOpacity: opacity,
      fillColor: color,
      fillOpacity: Math.min(0.3,opacity * 0.25)
    };

    const labelBits = {
      labelAlign: 'lb',
      fontSize: fontPx(style),
      fontFamily: 'Segoe UI, Arial, sans-serif',
      fontWeight: 'bold',
      fontColor: "#153c3b",
      labelOutlineColor: '#ffffff',
      labelOutlineWidth: 4
    };

    if (kind === 'Point') {
      Object.assign(symbol, {
        graphicName: Markers.includes(style.marker) ? style.marker : 'circle',
        pointRadius: size,
        strokeColor: "#ffffff",
        strokeWidth: 2,
        strokeOpacity: 1,
        fillOpacity: opacity,
        label,
        labelXOffset: size + 7,
        labelYOffset: size + 7,
        ...labelBits
      });
    } else if(label) {
      Object.assign(symbol,{ label, labelXOffset: 8, labelYOffset: 8, ...labelBits });
    }
    return symbol;
  }

  const matches = (f, term) =>
    !term || Object.values(f.properties || {}).some((v) => String(v ?? '').toLowerCase().includes(term));

  // grid clustering in screen space, ~64px mercator cells at current zoom
  function clusterPts(visible) {
    let scale = 256 * Math.pow(2, Math.max(1, zoomNow())) / 64;
    const groups = new Map();

    for (const { f,i } of visible){
      const [lon, rawLat] = f.geometry.coordinates;
      const lat = Math.min(85.05, Math.max(-85.05, rawLat));
      const phi = lat * Math.PI / 180;
      const x = Math.floor((lon + 180) / 360 * scale);
      let y = Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + phi / 2)) / Math.PI) / 2 * scale);
      const key = `${x}:${y}`;

      let g = groups.get(key);
      if(!g){
        g = { n: 0, lon: 0, lat: 0, first: f,i };
        groups.set(key, g);
      }
      g.n++;
      g.lon += lon;
      g.lat += rawLat;
    }

    let out = [];
    for(const g of groups.values()) {
      const f = g.n === 1
        ? g.first
        : { geometry: { type: 'Point', coordinates: [g.lon / g.n, g.lat / g.n] }, properties: { cluster_count: g.n } };
      out.push({ i: g.i, f,cluster: g.n });
    }
    return out;
  }

  function renderLayer(item, entry){
    entry.original = item;
    entry.layer.setVisibility(item.visible !== false);
    entry.layer.destroyFeatures();

    const term = String(item.filter || '').trim().toLowerCase();
    let visible = item.features.map((f, i) => ({ f, i })).filter(({ f }) => matches(f, term));
    const doCluster = item.cluster &&
      visible.length > 150 &&
      visible.every(({ f }) => f.geometry.type === "Point") &&
      zoomNow() <= 13;

    let toRender = doCluster ? clusterPts(visible) : visible;
    const picked = selections.get(item.id) || new Set();
    let totalVertices = 0;

    const olFs = toRender.map(({ f, i, cluster }) => {
      const geom = toOl(f.geometry);
      totalVertices += f.geometry.type === 'Point' ? 1
        : f.geometry.type === 'LineString' ? f.geometry.coordinates.length
          : f.geometry.coordinates[0].length;
      if (totalVertices > 100000) throw new Error('Imported layer too large.');

      const st = symbolFor(item, f.geometry.type, f.properties);
      if (picked.has(i)) {
        st.strokeColor = "#ec4e16";
        st.strokeWidth = 4;
        st.pointRadius = Math.min(24, (st.pointRadius || 8) + 4);
      }
      if (cluster > 1) {
        Object.assign(st, {
          label: String(cluster),
          pointRadius: Math.min(22, 9 + Math.log2(cluster) * 1.8),
          fillColor: '#064d57',
          strokeColor: '#ffffff',
          fontColor: '#ffffff',
          fontSize: '13px',
          labelXOffset: 0,
          labelYOffset: 0,
          labelAlign: 'cm'
        });
      }
      return new OL.Feature.Vector(geom, { toolkitIndex: i }, st);
    });

    entry.layer.addFeatures(olFs);
  }

  function syncLayers(rows){
    if (!Array.isArray(rows) || rows.length > 30) throw new Error('Too many layers.');

    const ids = new Set();
    for(const item of rows) {
      if (!item || !/^[a-zA-Z0-9_-]{1,60}$/.test(item.id) || ids.has(item.id) ||
          !Array.isArray(item.features) || item.features.length > 10000) {
        throw new Error("Invalid layer data.");
      }
      ids.add(item.id);
    }

    // drop layers the panel no longer has
    for(const [id, entry] of importedLayers) {
      if (ids.has(id)) continue;
      map.removeLayer(entry.layer);
      entry.layer.destroy();
      importedLayers.delete(id);
      selections.delete(id);
    }

    for (const item of rows){
      let entry = importedLayers.get(item.id);
      if (!entry) {
        const olLayer = new OL.Layer.Vector(`Toolkit: ${String(item.name || 'Imported').slice(0, 70)}`, {
          displayInLayerSwitcher: false
        });
        map.addLayer(olLayer);
        entry = { layer: olLayer };
        importedLayers.set(item.id, entry);
      }
      renderLayer(item, entry);
    }
  }

  function finishSketch_() {
    const control = controls[mode];
    const n = control?.handler?.line?.geometry?.components?.length || 0;
    // the sketch has 1 extra vertex following the mouse
    if ((mode === "line" && n >= 3) || (mode === 'polygon' && n >= 5)) control.finishSketch();
    else send('error', { message: 'Add at least two line vertices or three polygon vertices before finishing.' });
  }

  function pairLine(codeA, codeB) {
    if (typeof codeA !== 'string' || typeof codeB !== 'string' || codeA === codeB) return;

    const all = getStations();
    const a = all.find((s) => s.code === codeA);
    const b = all.find((s) => s.code === codeB);
    if (!a || !b) return;

    setMode("browse");
    const line = new OL.Geometry.LineString(
      [a, b].map((s) => new OL.Geometry.Point(s.lon, s.lat).transform(WGS(), map.getProjectionObject()))
    );
    const feature = new OL.Feature.Vector(line);
    drawLyr.addFeatures([feature]);
    finish(feature, `${a.code} → ${b.code}`);
  }

  function fitLayer(id) {
    const bounds = importedLayers.get(id)?.layer?.getDataExtent?.();
    if (!bounds) {
      send('error', { message: 'The selected layer has no visible features to zoom to.' });
      return;
    }
    let isSinglePoint = Math.abs(bounds.right - bounds.left) < 1e-9 && Math.abs(bounds.top - bounds.bottom) < 1e-9;
    if(isSinglePoint) map.setCenter(bounds.getCenterLonLat(), Math.min(13, map.numZoomLevels - 1));
    else map.zoomToExtent(bounds.clone().scale(1.18), true);
  }

  let ALLOWED = [
    "snapshot",'mode','finish', 'undo', 'clear', 'zoom', 'pair', 'reject','layers',
    'restoreDrawings', "setDrawingsVisible", "drawingsStyle", 'fitLayer', 'removeDrawing',
    'addGeometry', "selection"
  ];

  let recent = [];

  function handle(msg) {
    switch(msg.type) {
      case "snapshot":
        send('snapshot', {
          stations: getStations(),
          capturedAt: new Date().toISOString(),
          projection: map.getProjectionObject().getCode()
        });
        send('mapZoom',{ zoom: zoomNow() });
        break;

      case 'mode':
        setMode(msg.mode);
        break;

      case 'finish':
        finishSketch_();
        break;

      case "undo":
        if (mode !== 'browse') controls[mode]?.undo();
        else if(done_.length) remove(done_.at(-1).id);
        break;

      case 'removeDrawing':
      case 'reject':
        if(Number.isSafeInteger(msg.id)) remove(msg.id);
        break;

      case 'addGeometry': {
        const feature = new OL.Feature.Vector(toOl(msg.geometry));
        drawLyr.addFeatures([feature]);
        finish(feature, typeof msg.label === 'string' ? msg.label.slice(0, 80) : "Buffer");
        break;
      }

      case 'selection': {
        const entry = importedLayers.get(msg.id);
        if(entry && Array.isArray(msg.indices) && msg.indices.length <= 10000){
          const max = entry.original.features.length;
          selections.set(msg.id, new Set(msg.indices.filter((n) => Number.isSafeInteger(n) && n >= 0 && n < max)));
          renderLayer(entry.original,entry);
        }
        break;
      }

      case 'clear':
        setMode('browse');
        drawLyr.destroyFeatures();
        done_.length = 0;
        send("cleared");
        break;

      case "zoom":
        if (okCoord(msg.point)) {
          const center = new OL.LonLat(...msg.point).transform(WGS(), map.getProjectionObject());
          map.setCenter(center, Math.min(12, map.numZoomLevels - 1));
        }
        break;

      case 'pair':
        pairLine(msg.a, msg.b);
        break;

      case 'layers':
        syncLayers(msg.layers);
        send("layersReady");
        break;

      case "fitLayer":
        fitLayer(msg.id);
        break;

      case "restoreDrawings":
        restoreDrawings(msg.drawings);
        send("drawingsReady");
        break;

      case "setDrawingsVisible":
        drawLyr.setVisibility(msg.visible !== false);
        break;

      case 'drawingsStyle':
        drawLyr.styleMap = drawStyle(msg.style, "label");
        drawLyr.redraw();
        break;
    }
  }

  window.addEventListener('message', (event) => {
    if(event.source !== window || event.origin !== ORIGIN) return;

    const msg = event.data;
    if (!msg || msg.channel !== CHANNEL || msg.direction !== 'to-map' || typeof msg.type !== "string") return;

    // rate limit, 40 msgs/sec max
    const now = Date.now();
    recent = recent.filter((t) => now - t < 1000);
    if(recent.length >= 40) return;
    recent.push(now);

    if (!ALLOWED.includes(msg.type)) return;

    try {
      if(!initialize()){
        if (msg.type === 'snapshot') send('waiting');
        return;
      }
      handle(msg);
    } catch (e) {
      send("error", { message: `Map operation failed: ${String(e.message || "unknown").slice(0, 130)}` });
    }
  });
})();
