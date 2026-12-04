// The toolkit panel (isolated world). Builds the UI in a shadow root, talks to
// bridge.js through postMessage and saves the workspace to chrome.storage.local.
// No network or cross-origin requests.
(() => {
  'use strict';

  // any site, as long as the page path ends with /Map/SensorMap.aspx
  if (!/^https?:$/.test(location.protocol) ||
      !location.pathname.toLowerCase().endsWith('/map/sensormap.aspx') ||
      window.top !== window) {
    return;
  }

  const Core = globalThis.GnssCorsCore;
  const Excel = globalThis.GnssCorsExcel;
  const BigImport = globalThis.GnssCorsLargeImport;
  const GisExport = globalThis.GnssCorsGisExport;
  const GisImport = globalThis.GnssCorsGisImport;
  const Spatial = globalThis.GnssCorsSpatial;
  const Legend = globalThis.GnssCorsLegend;
  if (!Core || !Excel || !BigImport || !GisExport || !GisImport || !Spatial || !Legend) return;

  // Injected twice (e.g. via the toolbar button)? Just bring the panel back.
  if (typeof globalThis.__gnssCorsRestorePanel === 'function') {
    globalThis.__gnssCorsRestorePanel();
    return;
  }
  if (document.getElementById('gnss-cors-toolkit')) return;

  const CHANNEL = 'gnss-cors-toolkit-v2';
  const ORIGIN = location.origin;
  const STORAGE_KEY = 'gnssCorsWorkspaceV2';
  const DRAWINGS_LAYER_ID = 'toolkit_drawings';
  const PAGE_SIZE = 40;

  // ---- state ----
  let stations = [];
  let drawings = [];
  let layers = [];
  let capturedAt = '';
  let mode = 'browse';
  let connected = false;
  let selectedStationCode = '';
  let initialized = false;
  let currentFile = '';
  let importInspection = null;
  let importTicket = 0; // bumped on each new import so stale async results are ignored
  let selectedDrawing = null;
  let lastStationSignature = '';
  let saveTimer = null;
  let mapZoom = null;

  const selectedRows = new Map(); // layer id -> Set of feature indexes
  let attrPage = 0;
  let attrQuery = '';
  let attrLayerId = '';

  const drawingStyle = { color: '#087e70', width: 3, opacity: 0.85 };
  let drawingVisible = true;

  // ---- host element / shadow root ----
  const host = document.createElement('aside');
  host.id = 'gnss-cors-toolkit';

  function restorePanel() {
    const target = document.body || document.documentElement;
    if (target && !host.isConnected) target.append(host);
    host.style.display = 'block';
  }
  restorePanel();
  globalThis.__gnssCorsRestorePanel = restorePanel;

  // SensorMap sometimes rebuilds the body; put the panel back if it gets removed
  new MutationObserver(() => {
    if (!host.isConnected) restorePanel();
  }).observe(document.documentElement, { childList: true, subtree: true });

  const root = host.attachShadow({ mode: 'open' });
  const css = document.createElement('style');
  css.textContent = `
    :host{all:initial;position:fixed;top:66px;right:15px;z-index:2147483646;pointer-events:auto;color:#1d3e3b;font:13px/1.42 system-ui,-apple-system,Segoe UI,sans-serif;color-scheme:light}
    *,*:before,*:after{box-sizing:border-box}
    .panel{width:392px;max-width:calc(100vw - 20px);background:#fff;border:1px solid #b9d6ce;border-radius:15px;box-shadow:0 12px 35px #142e3340;overflow:hidden}
    header{display:flex;align-items:center;gap:8px;background:#104c4d;color:#fff;padding:12px 14px}
    h2{font-size:15px;font-weight:750;margin:0}
    header small{display:block;color:#b9e5d9;font-size:10px;margin-top:2px}
    header .developer-byline{display:block;color:#d0f0e8;font-size:10px;font-weight:600;margin-top:3px}
    header button{margin-left:auto;color:#fff;background:#ffffff20;border-color:#fff4;min-width:34px}
    .tabs{display:flex;align-items:center;padding:7px;gap:4px;background:#edf5f2;border-bottom:1px solid #d9e9e4;overflow:auto}
    .tabs button{font-size:11px;flex:1;white-space:nowrap;padding:6px 3px;min-height:29px;border-radius:6px}
    .tabs button.active{background:#097b71;color:#fff;border-color:#097b71}
    .body{padding:12px 14px;max-height:calc(100vh - 185px);overflow:auto}
    .body[hidden],.section[hidden],[hidden]{display:none!important}
    .status{padding:8px 10px;background:#eaf6f0;color:#256655;font-size:11px;margin:0 0 10px;border-radius:7px}
    .status.error{background:#fff1e8;color:#8d4c2b}
    h3{font-size:12px;letter-spacing:.4px;color:#1f655b;margin:12px 0 7px}
    label{display:block;font-size:11px;font-weight:650;margin:8px 0 4px}
    button,input,select{font:inherit;color:#173d37;background:#fff;border:1px solid #bcd1ca;border-radius:7px;min-height:33px;padding:6px 8px}
    button{cursor:pointer}
    button:hover{background:#e6f6ef}
    button:disabled{cursor:default;opacity:.48}
    button.active{background:#047d70;color:#fff;border-color:#047d70}
    button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid #078779;outline-offset:1px}
    input,select{width:100%}
    input[type=checkbox],input[type=color],input[type=range]{width:auto;min-height:auto;padding:0}
    input[type=color]{width:34px;height:29px}
    input[type=range]{width:75px}
    .grid{display:grid;grid-template-columns:1fr 1fr;gap:6px}
    .row{display:flex;gap:6px;align-items:center;margin:7px 0}
    .row>button{flex:1}
    .small{font-size:11px;color:#5f7772;margin:7px 0}
    .muted{color:#68837c}
    .cards{display:grid;grid-template-columns:repeat(2,1fr);gap:7px}
    .card{padding:9px;border-radius:9px;background:#f0f8f5;border:1px solid #dceee7}
    .card b{font-size:21px;display:block;color:#087668}
    .card span{font-size:10px;color:#57746c}
    .result{border:1px solid #c6ded4;border-radius:9px;padding:10px;background:#f7fbf9;margin:9px 0}
    .value{font-size:22px;font-weight:750;color:#06756b}
    .detail{font-size:11px;white-space:pre-line;overflow-wrap:anywhere}
    .section-sep{border:0;border-top:1px solid #e1ece7;margin:12px 0}
    .count{font-size:11px;color:#52746a;margin:7px 0}
    .nearest{display:block;width:100%;text-align:left;margin:4px 0;font-size:11px}
    .table-scroll{max-height:185px;overflow:auto;border:1px solid #e1ece8;border-radius:7px}
    table{width:100%;border-collapse:collapse;font-size:10px}
    th,td{border-bottom:1px solid #edf2f0;padding:5px 4px;text-align:left;font-variant-numeric:tabular-nums}
    th{position:sticky;top:0;background:#edf6f1}
    .layer{border:1px solid #d6e9e1;border-radius:13px;background:linear-gradient(180deg,#fbfefd,#f7faf8);padding:11px;margin:10px 0;box-shadow:0 3px 11px #153e3410}
    .layer-head{display:flex;align-items:center;gap:8px}
    .layer-head strong{flex:1}
    .layer-sub{font-size:10px;color:#5a756c;padding:4px 0 6px;line-height:1.45}
    .layer-controls{display:grid;grid-template-columns:1fr 1fr;column-gap:8px;row-gap:6px;margin:6px 0}
    .layer-controls label{margin:2px 0}
    .layer-controls input,.layer-controls select{min-width:0;max-width:100%}
    .layer-action-row{display:flex;gap:6px;align-items:center;margin:9px 0 2px}
    .layer-action-row button{flex:1;font-size:10px;padding:5px}
    .layer-badge{display:inline-flex;font-size:10px;color:#6a511c;background:#fff1cc;border:1px solid #ecd495;border-radius:999px;padding:3px 7px}
    .layer-swatch{width:25px;height:25px;border:2px solid #fff;box-shadow:0 0 0 1px #b6cec4,0 2px 6px #082a2230;border-radius:50%;flex-shrink:0;display:inline-grid;place-items:center}
    .layer-swatch:after{content:'';display:block;width:8px;height:8px;border:1px solid #fff8;border-radius:100%;background:#fff9}
    .layer input[type=search]{min-height:30px}
    .layer pre{overflow:auto;max-height:155px;white-space:pre-wrap;overflow-wrap:anywhere;background:#ecf4f1;padding:8px;border-radius:8px;font-size:10px}
    .layer details{margin-top:8px}
    .layer summary{cursor:pointer;font-size:11px;font-weight:650;color:#1d6457}
    .attrib-scroll{max-height:300px;overflow:auto;border:1px solid #d6e9e1;margin:8px 0}
    .attrib-scroll table{white-space:nowrap}
    .attrib-scroll td{max-width:125px;overflow:hidden;text-overflow:ellipsis}
    .attrib-scroll th{z-index:1}
    .pill{display:inline-block;background:#e9f6f1;padding:3px 5px;border-radius:6px;font-size:10px}
    .danger{color:#953d2d}
    .developer-credit{display:block;margin-top:5px;color:#235c54;font-weight:650;font-size:11px}
    .notice{font-size:10px;color:#6c6b51;background:#fef9e9;border-radius:7px;padding:8px;margin:8px 0}
    footer{border-top:1px solid #e4ece7;font-size:10px;color:#647d76;padding-top:9px;margin-top:13px}
    .map-legend{position:fixed;left:15px;bottom:15px;width:300px;max-width:calc(100vw - 30px);background:white;border:1px solid #b4d6cb;box-shadow:0 8px 27px #102a2c3b;border-radius:12px;overflow:hidden;font-size:11px;max-height:min(65vh,540px);display:flex;flex-direction:column}
    .map-legend .legend-header{background:#104c4d;color:#fff;padding:7px 10px;display:flex;align-items:center;gap:7px;justify-content:space-between;font-weight:700}
    .map-legend .legend-header button{border:1px solid #ffffff55;color:white;background:#ffffff22;font-size:11px;min-height:24px;padding:2px 8px}
    .map-legend .legend-content{padding:8px 10px;overflow-y:auto;max-height:calc(min(65vh,540px) - 35px)}
    .legend-content .legend-group{font-weight:700;color:#145b50;margin:8px 0 3px}
    .legend-content .legend-entry{display:flex;align-items:center;gap:8px;margin:5px 0}
    .legend-entry .legend-text{flex:1;min-width:0;overflow-wrap:anywhere}
    .legend-content .legend-note{font-size:10px;color:#597770;margin:4px 0 7px;line-height:1.4}
    .legend-icon{width:16px;height:16px;flex-shrink:0;background:#1376b4;border:2px solid #fff;box-shadow:0 0 0 1px #99b3aa;border-radius:50%;display:inline-flex;align-items:center;justify-content:center;color:white;font-size:9px;font-weight:bold}
    .legend-icon.square{border-radius:2px}
    .legend-icon.diamond{border-radius:1px;transform:scale(.75) rotate(45deg)}
    .legend-icon.triangle{border:0;box-shadow:none;border-radius:0;clip-path:polygon(50% 0,100% 100%,0 100%)}
    .legend-icon.star{border:0;box-shadow:none;border-radius:0;clip-path:polygon(50% 0,61% 35%,98% 35%,67% 58%,79% 95%,50% 73%,21% 95%,33% 58%,2% 35%,39% 35%)}
    .legend-icon.cross{border:0;box-shadow:none;border-radius:0;clip-path:polygon(35% 0,65% 0,65% 35%,100% 35%,100% 65%,65% 65%,65% 100%,35% 100%,35% 65%,0 65%,0 35%,35% 35%)}
    .legend-icon.line{width:23px;height:0;min-height:0;border:0;border-top:3px solid #087e70;border-radius:0;box-shadow:none;background:transparent}
    .legend-icon.polygon{border-radius:3px;background:#087e7033;border:2px solid #087e70}
    .legend-icon.cluster{width:28px;height:25px;border:2px solid white;background:#064d57;box-shadow:0 0 0 1px #99b3aa}
    .legend-content hr{border:0;border-top:1px solid #e3ede9;margin:7px 0}
    @media(max-height:600px){:host{top:8px}.body{max-height:calc(100vh - 115px)}}
  `;
  root.append(css);

  // ---- small DOM helpers ----
  function el(tag, text = '', cls = '', parent = null) {
    const node = document.createElement(tag);
    if (text !== null) node.textContent = text;
    if (cls) node.className = cls;
    if (parent) parent.append(node);
    return node;
  }

  function button(parent, text, onClick, cls = '') {
    const b = el('button', text, cls, parent);
    b.type = 'button';
    b.addEventListener('click', (e) => {
      if (e.isTrusted) onClick(); // ignore clicks synthesised by page scripts
    });
    return b;
  }

  const label = (parent, text) => el('label', text, '', parent);

  function input(parent, type = 'text', value = '') {
    const node = el('input', '', '', parent);
    node.type = type;
    if (value) node.value = value;
    return node;
  }

  function setOptions(selectEl, options, value) {
    selectEl.replaceChildren();
    for (const [v, text] of options) {
      const opt = el('option', text, '', selectEl);
      opt.value = String(v);
    }
    selectEl.value = value;
  }

  function select(parent, options = [], value = '') {
    const node = el('select', '', '', parent);
    setOptions(node, options, value);
    return node;
  }

  function send(type, payload = {}) {
    window.postMessage({ channel: CHANNEL, direction: 'to-map', type, ...payload }, ORIGIN);
  }

  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

  // ---- panel frame ----
  const panel = el('section', null, 'panel', root);
  panel.setAttribute('aria-label', 'GNSS CORS Map Toolkit GIS toolbar');

  const header = el('header', null, '', panel);
  const headerTitle = el('div', null, '', header);
  el('h2', 'GNSS CORS Map Toolkit 0.4.2', '', headerTitle);
  el('small', 'Measure · CORS health · import · layers · export', '', headerTitle);
  el('span', 'Developed by Abdulwasiu Salawu', 'developer-byline', headerTitle);

  const collapseBtn = button(header, '−', () => {
    const closing = !body.hidden;
    body.hidden = closing;
    tabs.hidden = closing;
    collapseBtn.textContent = closing ? '+' : '−';
    if (closing) send('mode', { mode: 'browse' });
  });
  collapseBtn.title = 'Collapse toolbar';

  const tabs = el('nav', null, 'tabs', panel);
  const tabButtons = {};
  const body = el('div', null, 'body', panel);

  const status = el('div', 'Waiting for SensorMap…', 'status', body);
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  function say(text, isError = false) {
    status.textContent = String(text).slice(0, 260);
    status.className = isError ? 'status error' : 'status';
  }

  // ---- legend (stays on the map even when the toolbar is collapsed) ----
  const legendDock = el('section', null, 'map-legend', root);
  legendDock.setAttribute('aria-label', 'Map legend');
  const legendHeader = el('div', null, 'legend-header', legendDock);
  el('span', 'Map legend · Toolkit + SensorMap', '', legendHeader);
  const legendToggle = button(legendHeader, 'Hide', () => {
    legendContent.hidden = !legendContent.hidden;
    legendToggle.textContent = legendContent.hidden ? 'Show' : 'Hide';
    legendToggle.setAttribute('aria-expanded', String(!legendContent.hidden));
  });
  const legendContent = el('div', null, 'legend-content', legendDock);
  legendToggle.setAttribute('aria-expanded', 'true');

  function legendEntry(parent, type, color, title, tooltip = '') {
    const row = el('div', null, 'legend-entry', parent);
    const icon = el('span', null, `legend-icon ${type || ''}`, row);

    if (type === 'line') {
      icon.style.borderTopColor = color;
    } else if (type === 'polygon') {
      icon.style.borderColor = color;
      icon.style.backgroundColor = color + '33';
    } else {
      icon.style.backgroundColor = color;
    }
    if (type === 'cluster') icon.textContent = '12';

    const text = el('span', title, 'legend-text', row);
    if (tooltip) text.title = tooltip;
    return row;
  }

  const legendNote = (text) => el('div', text, 'legend-note', legendContent);
  const legendGroup = (text) => el('div', text, 'legend-group', legendContent);
  const iconFor = (type, pointIcon) => (type === 'LineString' ? 'line' : type === 'Polygon' ? 'polygon' : pointIcon);
  const typeName = (type) => (type === 'LineString' ? 'Line' : type);

  function updateLegend() {
    const data = Legend.build({ layers, drawings, drawingStyle, drawingVisible, stations, capturedAt, zoom: mapZoom });
    const fmt = Legend.formatCount;
    legendContent.replaceChildren();

    // SensorMap's own stations
    legendGroup('Native SensorMap CORS stations');
    legendNote('Native station marker colors belong to SensorMap; this extension does not assign or interpret them. Click a station or consult the site legend.');
    const total = data.native.stationCount;
    legendNote(total ? `${fmt(total)} stations read · sensor health data (not pin colors)` : 'Station status data not yet available.');
    if (total) {
      for (const code of [1, 2, 3, 0]) {
        const count = data.native.counts[code];
        if (count) legendEntry(legendContent, '', '#718c8a', `${code} · ${Legend.STATUS_LABELS[code]} — ${fmt(count)}`);
      }
      if (data.native.counts.unknown) {
        legendEntry(legendContent, '', '#718c8a', `Unknown health — ${fmt(data.native.counts.unknown)}`);
      }
      if (data.native.capturedAt) legendNote(`Snapshot read: ${new Date(data.native.capturedAt).toLocaleString()}`);
    }

    // imported layers
    el('hr', null, '', legendContent);
    legendGroup('Imported layers (visible only)');
    if (!data.layers.length) legendNote('No imported layers currently visible.');

    for (const layer of data.layers) {
      legendGroup(`${layer.name} · ${fmt(layer.count)} shown`);
      for (const type of ['Point', 'LineString', 'Polygon']) {
        const count = layer.types[type];
        if (count) legendEntry(legendContent, iconFor(type, layer.marker), layer.color, `${typeName(type)} · ${fmt(count)}`);
      }

      if (layer.statusColumn) {
        legendNote(`Color by ${layer.statusColumn}:`);
        for (const code of [1, 2, 3, 0]) {
          if (layer.statusCounts[code]) {
            legendEntry(legendContent, layer.marker, Legend.STATUS_COLORS[code],
              `${code} · ${Legend.STATUS_LABELS[code]} (${fmt(layer.statusCounts[code])})`);
          }
        }
        if (layer.statusCounts.unknown) {
          legendEntry(legendContent, layer.marker, layer.color, `Other / missing values (${fmt(layer.statusCounts.unknown)})`);
        }
      }

      if (layer.cluster) legendEntry(legendContent, 'cluster', data.clustering.color, '12 = 12 points grouped at this zoom');
      if (layer.sampled) legendNote(`Sampled: ${fmt(layer.total)} of ${fmt(layer.totalValid)} source records mapped.`);
      if (layer.aggregated) legendNote('Density aggregates: original points are not preserved as individual features.');

      const imported = layer.importedAt ? ' · Imported: ' + new Date(layer.importedAt).toLocaleDateString() : '';
      legendNote(`Source: ${layer.sourceName} · CRS: ${layer.crs}${imported}`);
    }

    // drawings
    el('hr', null, '', legendContent);
    legendGroup('Drawings');
    if (!data.drawings.visible) {
      legendNote('Hidden');
    } else if (!data.drawings.total) {
      legendNote('No drawings currently shown.');
    } else {
      for (const type of ['Point', 'LineString', 'Polygon']) {
        const count = data.drawings.types[type];
        if (count) legendEntry(legendContent, iconFor(type, ''), data.drawings.color, `${typeName(type)} · ${fmt(count)}`);
      }
    }
  }
  updateLegend();

  // ---- tabs ----
  const sections = {};
  for (const name of ['Draw', 'CORS', 'Health', 'Layers', 'Export']) {
    tabButtons[name] = button(tabs, name, () => switchTab(name));
    sections[name] = el('section', null, 'section', body);
  }

  function switchTab(name) {
    for (const [key, section] of Object.entries(sections)) {
      section.hidden = key !== name;
      tabButtons[key].classList.toggle('active', key === name);
    }
  }
  switchTab('Draw');

  // =====================================================================
  // Draw tab
  // =====================================================================
  const drawTab = sections.Draw;
  el('h3', 'Measure and digitize on SensorMap', '', drawTab);

  const modeGrid = el('div', null, 'grid', drawTab);
  const modeButtons = {};
  const modeHints = {
    line: 'Click each vertex along the line; double-click the last or press Finish.',
    polygon: 'Click around the boundary; double-click or press Finish.',
    point: 'Click the map to create a point.',
    nearest: 'Click any project location to find the closest CORS stations.'
  };
  const modeLabels = [
    ['line', 'Trace multi-point line'],
    ['polygon', 'Draw polygon / area'],
    ['point', 'Add point'],
    ['nearest', 'Nearest 5 CORS']
  ];
  for (const [id, text] of modeLabels) {
    modeButtons[id] = button(modeGrid, text, () => {
      send('mode', { mode: id });
      say(modeHints[id]);
    });
    modeButtons[id].disabled = true; // enabled once the map answers
  }

  const sketchRow = el('div', null, 'row', drawTab);
  const finishBtn = button(sketchRow, 'Finish', () => send('finish'));
  finishBtn.disabled = true;
  button(sketchRow, 'Undo', () => send('undo'));
  button(sketchRow, 'Browse', () => {
    send('mode', { mode: 'browse' });
    say('Browse mode enabled.');
  });
  el('p', 'Click successive vertices to trace roads or corridors. Automatic road snapping is not included.', 'small', drawTab);

  const resultBox = el('div', null, 'result', drawTab);
  el('div', 'Selected measurement', 'small', resultBox);
  const resultValue = el('div', '—', 'value', resultBox);
  const resultDetail = el('div', 'Draw or import a point, line or polygon.', 'detail', resultBox);
  const segmentDetails = el('details', null, '', resultBox);
  el('summary', 'Segment lengths', '', segmentDetails);
  const segmentList = el('ol', null, '', segmentDetails);
  segmentDetails.hidden = true;

  const drawingSelect = select(drawTab);
  drawingSelect.hidden = true;
  drawingSelect.setAttribute('aria-label', 'Saved drawings');
  const drawCount = el('div', 'No saved drawings.', 'count', drawTab);
  const nearestList = el('div', null, '', drawTab);

  const zoomTo = (s) => send('zoom', { point: [s.lon, s.lat] });

  function showDrawing(d) {
    selectedDrawing = d.id;
    drawingSelect.value = String(d.id);
    const m = Core.metrics(d.geometry);

    nearestList.replaceChildren();
    segmentList.replaceChildren();
    segmentDetails.hidden = !m.segmentsM.length;
    for (const len of m.segmentsM) el('li', Core.lengthLabel(len), '', segmentList);

    if (d.geometry.type === 'Point') {
      const [lon, lat] = d.geometry.coordinates;
      resultValue.textContent = 'Point';
      resultDetail.textContent = `${d.label}\nLatitude ${lat.toFixed(8)}°\nLongitude ${lon.toFixed(8)}°`;
    } else {
      const isLine = m.areaM2 === null;
      resultValue.textContent = isLine ? Core.lengthLabel(m.lengthM) : Core.areaLabel(m.areaM2);
      const extra = isLine ? '' : ` · Perimeter ${Core.lengthLabel(m.lengthM)} · ${(m.areaM2 / 10000).toFixed(3)} ha`;
      resultDetail.textContent = `${d.label}\n${m.vertices} vertices${extra}`;
    }

    if (d.purpose === 'nearest') {
      el('h3', 'Nearest stations', '', nearestList);
      if (!stations.length) {
        el('p', 'Station data not loaded.', 'small', nearestList);
      } else {
        for (const s of Core.nearest(d.geometry.coordinates, stations)) {
          button(nearestList, `${s.code} · ${Core.lengthLabel(s.distanceM)}`, () => zoomTo(s), 'nearest');
        }
      }
    }
  }

  drawingSelect.addEventListener('change', () => {
    const d = drawings.find((x) => String(x.id) === drawingSelect.value);
    if (d) showDrawing(d);
  });

  function refreshDrawings() {
    updateLegend();
    drawCount.textContent = `${drawings.length} saved drawing(s) · automatically saved on this device`;
    setOptions(drawingSelect, drawings.map((d) => [d.id, d.label]));
    drawingSelect.hidden = !drawings.length;

    const current = drawings.find((d) => d.id === selectedDrawing) || drawings.at(-1);
    if (current) {
      showDrawing(current);
    } else {
      selectedDrawing = null;
      resultValue.textContent = '—';
      resultDetail.textContent = 'Draw or import a point, line or polygon.';
      segmentDetails.hidden = true;
      nearestList.replaceChildren();
    }
    renderLayers();
  }

  const currentDrawing = () => drawings.find((x) => x.id === selectedDrawing);

  // Only ever touch the selected drawing here - no accidental "reset everything".
  el('h3', 'Manage saved drawings', '', drawTab);
  const drawingTools = el('div', null, 'grid', drawTab);

  button(drawingTools, 'Rename selected', () => {
    const d = currentDrawing();
    if (!d) return say('Select a saved drawing first.', true);
    const name = prompt('Rename drawing', d.label);
    if (name === null) return;
    const trimmed = name.trim().slice(0, 80);
    if (!trimmed) return say('Drawing name cannot be empty.', true);
    d.label = trimmed;
    refreshDrawings();
    persist();
    say('Drawing renamed.');
  });

  button(drawingTools, 'Delete selected', () => {
    const d = currentDrawing();
    if (!d) return say('Select a saved drawing first.', true);
    if (confirm(`Delete drawing “${d.label}”?`)) {
      send('removeDrawing', { id: d.id });
      say('Deleting selected drawing…');
    }
  });

  button(drawingTools, 'Clear all drawings', () => {
    if (!drawings.length) return say('There are no drawings to clear.');
    if (confirm(`Delete all ${drawings.length} saved drawings? This cannot be undone.`)) send('clear');
  });

  const bufferRow = el('div', null, 'row', drawTab);
  const bufferMeters = input(bufferRow, 'number', '500');
  bufferMeters.min = '1';
  bufferMeters.max = '100000';
  bufferMeters.step = '1';
  bufferMeters.title = 'Point buffer radius in metres';

  button(bufferRow, 'Buffer selected point', () => {
    const d = currentDrawing();
    if (d?.geometry?.type !== 'Point') return say('Select an existing point drawing first.', true);
    try {
      const radius = Number(bufferMeters.value);
      const geometry = Spatial.bufferPoint(d.geometry.coordinates, radius);
      send('addGeometry', { geometry, label: `Buffer ${radius} m around ${d.label}` });
      say('Creating approximate geodesic point buffer…');
    } catch (e) {
      say(e.message, true);
    }
  });
  el('p', 'For a point buffer select a point in Saved drawings. Distances are approximate; not legal survey boundaries.', 'small', drawTab);

  // =====================================================================
  // CORS tab
  // =====================================================================
  const corsTab = sections.CORS;
  el('h3', 'SensorMap stations', '', corsTab);
  const stationCount = el('div', 'Waiting for stations…', 'count', corsTab);

  label(corsTab, 'Station code or name');
  const stationSearch = input(corsTab, 'search');
  stationSearch.placeholder = 'Search QS01, RY, etc.';

  label(corsTab, 'Filter by sensor health code');
  const healthFilter = select(corsTab, [
    ['all', 'All codes'],
    ['0', 'Code 0 (unspecified)'],
    ['1', 'Active (1)'],
    ['2', 'Communication / Latency Issues (2)'],
    ['3', 'No data received (3)'],
    ['unknown', 'Unknown']
  ], 'all');

  const stationSelect = select(corsTab);
  stationSelect.size = 5;
  stationSelect.setAttribute('aria-label', 'Station A');
  const stationInfo = el('div', null, 'detail', corsTab);

  const stationRow = el('div', null, 'row', corsTab);
  button(stationRow, 'Zoom to station', () => {
    const s = selectedStation();
    if (s) zoomTo(s);
  });
  button(stationRow, 'Refresh', () => {
    send('snapshot');
    say('Requesting station data from the map…');
  });

  label(corsTab, 'Measure between stations A and B');
  const pairSelect = select(corsTab);
  const pairRow = el('div', null, 'row', corsTab);
  button(pairRow, 'Measure A → B', () => {
    if (stationSelect.value === pairSelect.value) return say('Choose two different stations.', true);
    send('pair', { a: stationSelect.value, b: pairSelect.value });
    switchTab('Draw');
  });
  button(pairRow, 'Nearest to A', () => {
    const a = selectedStation();
    if (!a) return;
    say('Nearest stations to ' + a.code);
    showNearestStations([a.lon, a.lat], a.code);
  });

  const nearestPanel = el('div', null, '', corsTab);

  function showNearestStations(point, excludeCode = null) {
    nearestPanel.replaceChildren();
    if (!stations.length) return;
    el('h3', 'Nearest five stations', '', nearestPanel);
    const others = stations.filter((x) => x.code !== excludeCode);
    for (const s of Core.nearest(point, others)) {
      button(nearestPanel, `${s.code} · ${Core.lengthLabel(s.distanceM)}`, () => zoomTo(s), 'nearest');
    }
  }

  const sensorCode = (s) => s.statuses.sensor ?? s.health;

  function selectedStation() {
    return stations.find((s) => s.code === stationSelect.value);
  }

  function showStationDetail() {
    const s = selectedStation();
    selectedStationCode = s?.code || '';
    if (!s) {
      stationInfo.textContent = '';
      return;
    }
    stationInfo.textContent =
      `${s.code} · ${s.receiver}\n` +
      `${s.lat.toFixed(8)}°, ${s.lon.toFixed(8)}°\n` +
      `Height as reported: ${s.height ?? '—'} · Sensor: ${Core.healthLabel(sensorCode(s))} (code ${sensorCode(s) ?? '—'})`;
  }

  function filterStations() {
    const query = stationSearch.value.trim().toLowerCase();
    const code = healthFilter.value;

    const list = stations.filter((s) => {
      if (!(s.code + ' ' + s.name).toLowerCase().includes(query)) return false;
      if (code === 'all') return true;
      if (code === 'unknown') return sensorCode(s) == null;
      return String(sensorCode(s)) === code;
    });

    setOptions(stationSelect, list.map((s) => [s.code, s.code === s.name ? s.code : `${s.code} · ${s.name}`]), selectedStationCode);
    if (!stationSelect.value && list.length) stationSelect.selectedIndex = 0;
    showStationDetail();
  }

  stationSearch.addEventListener('input', filterStations);
  healthFilter.addEventListener('change', filterStations);
  stationSelect.addEventListener('change', showStationDetail);

  // =====================================================================
  // Health tab
  // =====================================================================
  const healthTab = sections.Health;
  el('h3', 'Live station health snapshot', '', healthTab);
  const healthCards = el('div', null, 'cards', healthTab);
  const healthTime = el('div', 'No station data received.', 'small', healthTab);
  el('p', 'Status categories: 1 = Active; 2 = Communication / Latency Issues; 3 = No data received. Code 0 has no assigned meaning here; it and missing values are counted separately. These are not numeric scores.', 'notice', healthTab);
  const healthTable = el('div', null, 'table-scroll', healthTab);
  el('h3', 'Receivers', '', healthTab);
  const receiverTable = el('div', null, 'table-scroll', healthTab);

  button(healthTab, 'Export Excel health report (.xlsx)', () => {
    if (!stations.length) return say('Station data is not loaded.', true);
    download(`gnss-cors-health-${stamp()}.xlsx`, Excel.writeXlsx(Core.healthReportSheets(stations, capturedAt)));
  });

  function renderHealth() {
    healthCards.replaceChildren();
    healthTable.replaceChildren();
    receiverTable.replaceChildren();
    if (!stations.length) return;

    const summary = Core.healthSummary(stations);
    const sensor = summary.byIndicator[0];
    const cards = [
      [summary.stationCount, 'Stations'],
      [sensor.counts[1], 'Active (1)'],
      [sensor.counts[2], 'Comm / Latency (2)'],
      [sensor.counts[3], 'No data (3)']
    ];
    for (const [value, caption] of cards) {
      const card = el('div', null, 'card', healthCards);
      el('b', String(value), '', card);
      el('span', caption, '', card);
    }
    healthTime.textContent = `Last read: ${new Date(capturedAt).toLocaleString()} · Snapshot only`;

    const table = el('table', null, '', healthTable);
    const headRow = el('tr', null, '', table);
    for (const h of ['Indicator', '0 (unspecified)', 'Active (1)', 'Comm / Latency (2)', 'No data (3)', 'Unknown']) {
      el('th', h, '', headRow);
    }
    for (const e of summary.byIndicator) {
      const row = el('tr', null, '', table);
      for (const v of [e.name, e.counts[0], e.counts[1], e.counts[2], e.counts[3], e.counts.unknown]) {
        el('td', String(v), '', row);
      }
    }

    const recTable = el('table', null, '', receiverTable);
    const recHead = el('tr', null, '', recTable);
    el('th', 'Receiver', '', recHead);
    el('th', 'Count', '', recHead);
    for (const [receiver, count] of Object.entries(summary.receivers)) {
      const row = el('tr', null, '', recTable);
      el('td', receiver, '', row);
      el('td', String(count), '', row);
    }
  }

  // =====================================================================
  // Layers tab - import
  // =====================================================================
  const layersTab = sections.Layers;
  el('h3', 'Import GIS files and tables', '', layersTab);

  const fileInput = input(layersTab, 'file');
  fileInput.accept = '.csv,.txt,.xlsx,.kml,.kmz,.zip,.shp,.dbf,.prj,.cpg';
  fileInput.multiple = true;
  fileInput.setAttribute('aria-label', 'Choose CSV, TXT, XLSX, KML, KMZ or a zipped Shapefile; loose Shapefile components can be selected together');
  const fileInfo = el('p', 'CSV/TXT/XLSX, KML, KMZ, Shapefile ZIP, or loose SHP + PRJ (+ DBF). Up to 64 MiB per file. All processing stays in Chrome.', 'small', layersTab);

  const sheetWrapper = el('div', null, '', layersTab);
  sheetWrapper.hidden = true;
  label(sheetWrapper, 'Excel worksheet');
  const sheetSelect = select(sheetWrapper);

  label(layersTab, 'New layer name');
  const layerNameInput = input(layersTab, 'text');
  layerNameInput.maxLength = 80;
  layerNameInput.placeholder = 'Survey control / pipeline / boundary';

  const coordCols = el('div', null, 'grid', layersTab);
  const latWrap = el('div', null, '', coordCols);
  const lonWrap = el('div', null, '', coordCols);
  label(latWrap, 'Latitude column');
  const latField = select(latWrap);
  label(lonWrap, 'Longitude column');
  const lonField = select(lonWrap);

  const geomOptions = el('div', null, 'grid', layersTab);
  const geomWrap = el('div', null, '', geomOptions);
  const nameWrap = el('div', null, '', geomOptions);
  label(geomWrap, 'Geometry type');
  const geomField = select(geomWrap, [['Point', 'Points'], ['LineString', 'Polyline'], ['Polygon', 'Polygon']], 'Point');
  label(nameWrap, 'Label column (None means no labels)');
  const nameField = select(nameWrap);

  label(layersTab, 'Coordinate reference system of tabular input');
  const importCrs = select(layersTab, [
    ['EPSG:4326', 'WGS 84 geographic (EPSG:4326), degrees'],
    ['EPSG:3857', 'Web Mercator (EPSG:3857), X/Y metres']
  ], 'EPSG:4326');

  label(layersTab, 'Large point dataset display');
  const displayMode = select(layersTab, [
    ['sample', 'Individual points (up to 10,000; sampled above)'],
    ['density', 'Density grid — all valid points counted']
  ], 'sample');
  geomField.addEventListener('change', () => {
    displayMode.disabled = geomField.value !== 'Point';
  });

  const groupOptions = el('div', null, 'grid', layersTab);
  const groupWrap = el('div', null, '', groupOptions);
  const orderWrap = el('div', null, '', groupOptions);
  label(groupWrap, 'Line/polygon ID column');
  const groupField = select(groupWrap);
  label(orderWrap, 'Vertex order column');
  const orderField = select(orderWrap);

  el('p',
    'Choose source CRS for tables. EPSG:3857 X/Y can be converted to WGS 84 for display; projected Saudi UTM and ' +
    'datum-shifted national reference frame (GRF17) inputs are not yet supported and must be converted externally. ' +
    'KML and KMZ are geographic WGS 84. Tabular coordinates are assumed WGS 84 decimal degrees unless EPSG:3857 is selected. ' +
    'Up to 10,000 individual points are retained; larger files are sampled unless density mode is selected. KML/KMZ use WGS 84. ' +
    'Shapefile import requires a WGS 84 geographic .prj; projected CRSs are refused (no silent reprojection). ' +
    'Complex polygon holes and unsupported geometries are skipped with a warning. Exports include mapped features, not omitted samples.',
    'notice', layersTab);

  const importRow = el('div', null, 'row', layersTab);
  const addBtn = button(importRow, 'Create layer from data', () => addImportedLayer());
  addBtn.disabled = true;
  const importProgress = el('p', '', 'small', layersTab);
  importProgress.setAttribute('aria-live', 'polite');

  const SUPPORTED_INPUT = /\.(shp|kml|kmz|zip|csv|txt|xlsx)$/i;
  const pickInputFile = () => Array.from(fileInput.files || []).find((x) => SUPPORTED_INPUT.test(x.name)) || fileInput.files?.[0];
  const newLayerId = () => `layer_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

  fileInput.addEventListener('change', async () => {
    const ticket = ++importTicket;
    addBtn.disabled = true;
    importInspection = null;

    const f = pickInputFile();
    if (!f) return;

    const isGis = GisImport.isGIS(f.name);
    sheetWrapper.hidden = isGis;
    coordCols.hidden = isGis;
    geomOptions.hidden = isGis;
    groupOptions.hidden = isGis;
    displayMode.disabled = isGis || geomField.value !== 'Point';

    try {
      if (isGis) {
        GisImport.checkFile(f);
        currentFile = f.name;
        layerNameInput.value = f.name.replace(/\.(kml|kmz|zip|shp)$/i, '').slice(0, 70);
        fileInfo.textContent = `${f.name} selected. Click Import GIS layer. For loose .shp, select its .prj and optional .dbf/.cpg together.`;
        addBtn.textContent = 'Import GIS layer';
        addBtn.disabled = false;
        say('GIS file selected; imported features will use their existing geometry.');
        return;
      }

      if (!/\.(csv|txt|xlsx)$/i.test(f.name)) {
        throw Error('For a loose shapefile, select the .shp file first along with its .prj and optional .dbf/.cpg.');
      }

      addBtn.textContent = 'Create layer from data';
      BigImport.checkFile(f);
      currentFile = f.name;
      layerNameInput.value = f.name.replace(/\.(csv|txt|xlsx)$/i, '').slice(0, 70);
      fileInfo.textContent = `Reading ${f.name} (${(f.size / 1048576).toFixed(2)} MiB) …`;

      const info = await BigImport.inspect(f, 0);
      if (ticket !== importTicket) return;

      importInspection = info;
      sheetWrapper.hidden = info.sheets.length < 2;
      setOptions(sheetSelect, info.sheets.map((s, i) => [i, s.name]), '0');
      previewColumns();
      say(`${f.name} ready. Select coordinate columns and map geometry.`);
    } catch (err) {
      if (ticket !== importTicket) return;
      say(`Import error: ${err.message}`, true);
      fileInfo.textContent = err.message;
    }
  });

  sheetSelect.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    if (!f || !importInspection) return;

    const ticket = ++importTicket;
    addBtn.disabled = true;
    const sheetIdx = Number(sheetSelect.value) || 0;
    fileInfo.textContent = `Reading worksheet ${sheetIdx + 1} …`;

    try {
      const info = await BigImport.inspect(f, sheetIdx);
      if (ticket !== importTicket) return;
      importInspection = info;
      previewColumns();
    } catch (err) {
      if (ticket !== importTicket) return;
      say(err.message, true);
      fileInfo.textContent = err.message;
    }
  });

  // Fill the column pickers and take a guess at lat/lon etc. from the header names.
  function previewColumns() {
    if (!importInspection) return;

    const info = importInspection;
    const headers = info.headers.map((v) => String(v ?? '').trim());
    const optional = [['', '— None —'], ...headers.filter(Boolean).map((x) => [x, x])];
    const required = optional.filter((x) => x[0]);
    const guess = (re) => headers.find((h) => re.test(h)) || '';
    const mercator = importCrs.value === 'EPSG:3857';

    setOptions(latField, required, guess(mercator ? /(^y$|northing|y_coord)/i : /(^lat$|latitude|lat_deg|y_deg)/i));
    setOptions(lonField, required, guess(mercator ? /(^x$|easting|x_coord)/i : /(^lon$|longitude|long_deg|lng|x_deg)/i));
    setOptions(nameField, optional, '');
    setOptions(groupField, optional, guess(/(group|line.?id|polygon.?id|feature.?id)/i));
    setOptions(orderField, optional, guess(/(order|vertex|sequence|seq|index)/i));

    const f = fileInput.files?.[0];
    fileInfo.textContent = `${info.sheets[info.sheetIndex].name}: ${headers.length} columns · ${(f.size / 1048576).toFixed(2)} MiB. All rows scanned when Create layer is pressed.`;
    addBtn.disabled = false;
    importProgress.textContent = '';
  }

  async function addImportedLayer() {
    const f = pickInputFile();
    if (!f) return;
    if (GisImport.isGIS(f.name)) return addGISLayer();
    if (!importInspection) return;
    if (layers.length >= Core.MAX_LAYERS) return say('Maximum 30 imported layers.', true);

    const ticket = ++importTicket;
    addBtn.disabled = true;
    importProgress.textContent = 'Reading data… 0%';

    try {
      const config = {
        lat: latField.value,
        lon: lonField.value,
        name: nameField.value,
        group: groupField.value,
        order: orderField.value,
        geometry: geomField.value,
        sourceCrs: importCrs.value,
        displayMode: displayMode.value
      };
      const result = await BigImport.buildLayer(f, importInspection, config, (pct) => {
        if (ticket === importTicket) importProgress.textContent = `Scanning ${f.name} … ${pct}%`;
      });
      if (ticket !== importTicket) return;

      const features = result.features;
      if (!features.length) throw Error('No valid geometry found.');

      const { stats } = result;
      const baseName = layerNameInput.value.trim() || currentFile;
      let layerName = baseName;
      if (result.aggregated) layerName = `${baseName.slice(0, 49)} [DENSITY ${stats.gridDegrees}°]`;
      else if (result.partial) layerName = `${baseName.slice(0, 48)} [SAMPLE ${features.length}/${stats.valid}]`;

      const layer = Core.layerSafe({
        id: newLayerId(),
        name: layerName,
        visible: true,
        cluster: features.length > 150,
        source: {
          filename: f.name,
          importedAt: new Date().toISOString(),
          originalCrs: importCrs.value,
          totalValid: stats.valid,
          sampled: result.partial,
          aggregated: result.aggregated === true,
          gridDegrees: stats.gridDegrees
        },
        style: {
          color: '#1376b4',
          width: 3,
          opacity: 0.9,
          marker: 'circle',
          markerSize: 9,
          labelColumn: result.aggregated ? '' : nameField.value,
          showLabels: !result.aggregated && !!nameField.value && features.length <= 1500,
          labelSize: 12
        },
        features
      });

      layers.push(layer);
      syncLayers();
      persist();
      renderLayers();

      const summary = `Scanned ${stats.valid.toLocaleString()} valid coordinates; mapped ${features.length.toLocaleString()} feature(s).`;
      let progress = result.aggregated
        ? `DENSITY GRID: All ${stats.valid.toLocaleString()} valid points counted in ${features.length.toLocaleString()} cells (${stats.gridDegrees}°). The mapped/exported features are cell centroids with counts, not original records.`
        : summary;
      if (result.partial) progress += ` POINT SAMPLE ONLY: ${stats.skipped.toLocaleString()} valid points were not mapped.`;
      if (stats.invalid) progress += ` ${stats.invalid.toLocaleString()} invalid rows skipped.`;
      importProgress.textContent = progress;

      if (result.aggregated) {
        say(`Density grid created: ${stats.valid.toLocaleString()} points counted in ${features.length} cells. Export contains aggregate cells only.`);
      } else if (result.partial) {
        say(`${summary} Representative sample only; exported layer does NOT include all input points.`);
      } else {
        say(summary);
      }
    } catch (err) {
      if (ticket !== importTicket) return;
      say(`Layer import failed: ${err.message}`, true);
      importProgress.textContent = err.message;
    } finally {
      if (ticket === importTicket) addBtn.disabled = false;
    }
  }

  async function addGISLayer() {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return;
    if (layers.length >= Core.MAX_LAYERS) return say('Maximum 30 imported layers.', true);

    const ticket = ++importTicket;
    addBtn.disabled = true;
    importProgress.textContent = 'Importing geographic features…';

    try {
      const result = await GisImport.parse(files);
      if (ticket !== importTicket) return;

      const count = result.features.length;
      const layer = Core.layerSafe({
        id: newLayerId(),
        name: layerNameInput.value.trim() || currentFile,
        visible: true,
        cluster: count > 150,
        source: {
          filename: currentFile,
          importedAt: new Date().toISOString(),
          totalValid: count,
          sampled: false,
          aggregated: false
        },
        style: {
          color: '#1376b4',
          width: 3,
          opacity: 0.9,
          marker: 'circle',
          markerSize: 7,
          labelColumn: 'name',
          showLabels: count <= 1500,
          labelSize: 11
        },
        features: result.features
      });

      layers.push(layer);
      syncLayers();
      persist();
      renderLayers();

      const total = count.toLocaleString();
      const { counts, warnings } = result;
      const warningText = warnings.length
        ? `${warnings.length} warning(s): ${warnings.slice(0, 3).join(' | ')}`
        : 'All features retained.';
      importProgress.textContent = `Imported ${total} features (${counts.points} points, ${counts.lines} lines, ${counts.polygons} polygons). ${warningText}`;
      say(`Imported ${total} GIS features. ${warnings.length ? 'Review import warnings below.' : 'No sampling.'}`);
    } catch (err) {
      if (ticket !== importTicket) return;
      say(`GIS import failed: ${err.message}`, true);
      importProgress.textContent = String(err.message || err);
    } finally {
      if (ticket === importTicket) addBtn.disabled = false;
    }
  }

  // ---- coverage references ----
  el('h3', 'Saudi 4G / 5G coverage reference', '', layersTab);
  el('p', 'Verified coverage polygons are NOT bundled. Compare coverage at a location using external sources, or import a licensed WGS 84 coverage KML/KMZ/Shapefile here. Do not treat crowd-sourced test points or station distance as verified coverage.', 'notice', layersTab);

  const coverageLinks = el('div', null, 'grid', layersTab);
  const coverageSites = [
    ['CST official coverage maps', 'https://www.cst.gov.sa/en/services/Coverage-Maps'],
    ['nPerf coverage by operator', 'https://www.nperf.com/en/map/SA/-/-/signal'],
    ['Mobily coverage checker', 'https://mobgis.mobily.com.sa/EportalClients/CoverageCheck/HomePageEN.html?lang=en'],
    ['Zain coverage map', 'https://sa.zain.com/en/5g-coverage?AF_language=en']
  ];
  for (const [title, url] of coverageSites) {
    const link = el('a', title, 'small', coverageLinks);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.style = 'color:#086c63;text-decoration:underline;padding:4px';
  }
  button(coverageLinks, 'Download field-coverage CSV template', () => {
    download('gnss-cors-4g-5g-observations-template.csv',
      'operator,technology,latitude,longitude,observed_utc,signal_dbm,measurement_source,notes\n',
      'text/csv;charset=utf-8');
  });

  // =====================================================================
  // Layers tab - layer manager
  // =====================================================================
  el('hr', null, 'section-sep', layersTab);
  el('h3', 'Layer manager', '', layersTab);
  const layerCount = el('p', 'No imported layers.', 'count', layersTab);
  const layerList = el('div', null, '', layersTab);

  function syncLayers() {
    updateLegend();
    if (!initialized) return;
    send('layers', { layers });
    send('setDrawingsVisible', { visible: drawingVisible });
    send('drawingsStyle', { style: drawingStyle });
  }

  // re-validate a layer after the user changes something, then push it to the map
  function applyLayerChange(layer) {
    try {
      Object.assign(layer, Core.layerSafe(layer));
      syncLayers();
      persist();
    } catch (e) {
      say(e.message, true);
    }
  }

  const matchesFilter = (f, term) =>
    !term || Object.values(f.properties || {}).some((v) => String(v ?? '').toLowerCase().includes(term));

  function exportLayer(layer, format) {
    try {
      const suffix = layer.source.sampled ? '_SAMPLED' : layer.source.aggregated ? '_AGGREGATED' : '';
      const name = `${String(layer.name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 45)}${suffix}_${stamp()}`;

      switch (format) {
        case 'csv': download(`${name}.csv`, GisExport.csv([layer]), 'text/csv;charset=utf-8'); break;
        case 'geojson': download(`${name}.geojson`, GisExport.geoJSON([layer]), 'application/geo+json'); break;
        case 'kml': download(`${name}.kml`, GisExport.kml([layer]), 'application/vnd.google-earth.kml+xml'); break;
        case 'kmz': download(`${name}.kmz`, GisExport.kmz([layer])); break;
        case 'shp': download(`${name}.zip`, GisExport.shapefile([layer])); break;
        default: throw Error('Unknown export format.');
      }

      if (layer.source.sampled) {
        say(`Exported MAPPED SAMPLE only (${layer.features.length} of ${layer.source.totalValid} valid rows). Full original file is not in workspace.`);
      } else if (layer.source.aggregated) {
        say(`Exported ${layer.features.length} DENSITY CELLS summarizing ${layer.source.totalValid.toLocaleString()} input points; original rows are not in this export.`);
      }
    } catch (err) {
      say(`Layer export error: ${err.message}`, true);
    }
  }

  function field(parent, title, control) {
    const cell = el('div', null, '', parent);
    label(cell, title);
    cell.append(control);
    return cell;
  }

  // One card in the layer manager. The drawings layer gets a reduced version.
  function layerCard(layer, isDrawings = false) {
    const card = el('div', null, 'layer', layerList);
    const head = el('div', null, 'layer-head', card);
    const visibleBox = input(head, 'checkbox');
    visibleBox.checked = isDrawings ? drawingVisible : layer.visible;
    visibleBox.setAttribute('aria-label', `Show ${layer.name}`);
    const swatch = el('span', null, 'layer-swatch', head);
    swatch.style.background = layer.style.color;
    el('strong', layer.name, '', head);

    const sub = el('div', isDrawings ? `${drawings.length} saved drawing(s)` : `${layer.features.length} mapped feature(s)`, 'layer-sub', card);

    if (!isDrawings && layer.source.aggregated) {
      el('span', `AGGREGATED · ${layer.source.totalValid.toLocaleString()} points → ${layer.features.length} cells (${layer.source.gridDegrees}° grid)`, 'layer-badge', card);
      el('div', 'Exports contain density centroids and counts, NOT the original point records.', 'layer-sub', card);
    }
    if (!isDrawings && layer.source.sampled) {
      el('span', `SAMPLED · ${layer.features.length} of ${layer.source.totalValid.toLocaleString()} valid points`, 'layer-badge', card);
      el('div', 'Exports contain only mapped features, not all rows from the original source file.', 'layer-sub', card);
    }

    visibleBox.addEventListener('change', () => {
      if (isDrawings) {
        drawingVisible = visibleBox.checked;
        send('setDrawingsVisible', { visible: drawingVisible });
        persist();
        updateLegend();
      } else {
        layer.visible = visibleBox.checked;
        applyLayerChange(layer);
      }
    });

    const styleChanged = () => {
      if (isDrawings) {
        send('drawingsStyle', { style: drawingStyle });
        persist();
        updateLegend();
      } else {
        applyLayerChange(layer);
      }
    };

    const controls = el('div', null, 'layer-controls', card);

    const colorInput = input(null, 'color');
    colorInput.value = layer.style.color;
    field(controls, 'Color', colorInput);

    const opacityInput = input(null, 'range');
    opacityInput.min = '0.1';
    opacityInput.max = '1';
    opacityInput.step = '0.1';
    opacityInput.value = String(layer.style.opacity);
    field(controls, 'Opacity', opacityInput);

    const widthSelect = select(null, Array.from({ length: 8 }, (_, i) => [i + 1, `${i + 1}px`]), String(layer.style.width));
    field(controls, 'Line width', widthSelect);

    colorInput.addEventListener('change', () => {
      layer.style.color = colorInput.value;
      swatch.style.background = colorInput.value;
      styleChanged();
    });
    opacityInput.addEventListener('change', () => {
      layer.style.opacity = Number(opacityInput.value);
      styleChanged();
    });
    widthSelect.addEventListener('change', () => {
      layer.style.width = Number(widthSelect.value);
      styleChanged();
    });

    if (isDrawings) return;

    const clusterRow = el('div', null, 'row', card);
    const clusterBox = input(clusterRow, 'checkbox');
    clusterBox.checked = layer.cluster === true;
    el('span', 'Cluster point markers at low zoom (original data preserved)', 'small', clusterRow);
    clusterBox.addEventListener('change', () => {
      layer.cluster = clusterBox.checked;
      applyLayerChange(layer);
    });

    const shapeSelect = select(null, Core.MARKER_SHAPES.map((x) => [x, x[0].toUpperCase() + x.slice(1)]), layer.style.marker);
    field(controls, 'Marker shape', shapeSelect);
    shapeSelect.addEventListener('change', () => {
      layer.style.marker = shapeSelect.value;
      applyLayerChange(layer);
    });

    const sizeSelect = select(null, [6, 8, 9, 11, 13, 16, 19].map((x) => [x, `${x}px`]), String(layer.style.markerSize));
    field(controls, 'Marker size', sizeSelect);
    sizeSelect.addEventListener('change', () => {
      layer.style.markerSize = Number(sizeSelect.value);
      applyLayerChange(layer);
    });

    const columns = [...new Set(layer.features.flatMap((f) => Object.keys(f.properties || {})))].slice(0, 35);

    const labelSelect = select(null, [['', 'None — no labels'], ...columns.map((x) => [x, x])], layer.style.labelColumn || '');
    field(controls, 'Label column', labelSelect);
    labelSelect.addEventListener('change', () => {
      layer.style.labelColumn = labelSelect.value;
      layer.style.showLabels = !!labelSelect.value;
      applyLayerChange(layer);
      renderLayers();
    });

    const labelToggle = input(null, 'checkbox');
    labelToggle.checked = layer.style.showLabels === true;
    labelToggle.disabled = !layer.style.labelColumn;
    const labelCell = el('div', null, '', controls);
    label(labelCell, 'Show labels');
    labelCell.append(labelToggle);
    labelToggle.addEventListener('change', () => {
      layer.style.showLabels = labelToggle.checked;
      applyLayerChange(layer);
    });

    const labelSizeSelect = select(null, [9, 10, 11, 12, 13, 14, 16, 18].map((x) => [x, `${x}px`]), String(layer.style.labelSize));
    field(controls, 'Label text size', labelSizeSelect);
    labelSizeSelect.addEventListener('change', () => {
      layer.style.labelSize = Number(labelSizeSelect.value);
      applyLayerChange(layer);
    });

    const statusSelect = select(null, [['', 'Uniform marker color'], ...columns.map((x) => [x, x])], layer.style.statusColumn || '');
    field(controls, 'Color by health/status code', statusSelect);
    statusSelect.addEventListener('change', () => {
      layer.style.statusColumn = statusSelect.value;
      applyLayerChange(layer);
    });
    if (layer.style.statusColumn) {
      el('div', 'Status colors: 1 Active = green · 2 Communication / Latency = amber · 3 No data = red · 0 = gray.', 'layer-sub', card);
    }

    const filterInput = input(card, 'search', layer.filter || '');
    filterInput.placeholder = 'Filter mapped features by any attribute…';
    filterInput.setAttribute('aria-label', `Search features in ${layer.name}`);
    let filterTimer;
    filterInput.addEventListener('input', () => {
      clearTimeout(filterTimer);
      layer.filter = filterInput.value.slice(0, 90);
      const term = layer.filter.toLowerCase();
      const shown = layer.features.filter((f) => matchesFilter(f, term));
      sub.textContent = `${shown.length} of ${layer.features.length} mapped features visible${layer.source.sampled ? ' · sampled layer' : ''}`;
      filterTimer = setTimeout(() => applyLayerChange(layer), 220);
    });

    const actions = el('div', null, 'layer-action-row', card);
    button(actions, 'Attribute table', () => {
      attrLayerId = layer.id;
      renderAttributeTable();
      attributePanel.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    button(actions, 'Fit to layer', () => send('fitLayer', { id: layer.id }));
    button(actions, 'Remove', () => {
      layers = layers.filter((x) => x.id !== layer.id);
      syncLayers();
      persist();
      renderLayers();
    });

    const exportRow = el('div', null, 'layer-action-row', card);
    const formatSelect = select(exportRow, [
      ['csv', 'CSV (attributes)'],
      ['geojson', 'GeoJSON'],
      ['kml', 'KML'],
      ['kmz', 'KMZ'],
      ['shp', 'Shapefile ZIP']
    ], 'geojson');
    formatSelect.style.flex = '2';
    button(exportRow, 'Export this layer', () => exportLayer(layer, formatSelect.value));

    const inspectBox = el('details', null, '', card);
    el('summary', 'Inspect coordinates and attributes', '', inspectBox);
    const featureOptions = layer.features.slice(0, 1500).map((f, i) => {
      const caption = String(f.properties?.[layer.style.labelColumn] ?? f.properties?.station_code ?? f.geometry.type).slice(0, 40);
      return [i, `${i + 1} · ${caption}`];
    });
    const featureSelect = select(inspectBox, featureOptions, '0');
    const featureJson = el('pre', '', '', inspectBox);
    const showFeature = () => {
      const f = layer.features[Number(featureSelect.value)];
      featureJson.textContent = f ? JSON.stringify({ geometry: f.geometry, properties: f.properties }, null, 2) : 'No feature';
    };
    featureSelect.addEventListener('change', showFeature);
    if (layer.features.length) showFeature();
  }

  function renderLayers() {
    updateLegend();
    layerList.replaceChildren();
    renderAttributeTable();
    layerCount.textContent = `${layers.length} imported layer(s) · ${drawings.length} drawings`;

    layerCard({ name: 'Drawings', style: drawingStyle }, true);
    for (const layer of layers) layerCard(layer);
  }

  // =====================================================================
  // Layers tab - attribute table and spatial selection
  // (paging only limits how many rows are in the DOM, not what gets exported)
  // =====================================================================
  el('hr', null, 'section-sep', layersTab);
  el('h3', 'Attribute table and spatial selection', '', layersTab);
  const attributePanel = el('div', null, '', layersTab);

  const attrLayerSelect = select(attributePanel);
  attrLayerSelect.setAttribute('aria-label', 'Choose layer for table');
  const attrSearch = input(attributePanel, 'search');
  attrSearch.placeholder = 'Search all attributes in selected layer';
  const attrSummary = el('p', 'Select a layer above.', 'small', attributePanel);
  const tableHolder = el('div', null, 'attrib-scroll', attributePanel);
  const tableActions = el('div', null, 'grid', attributePanel);

  const boundarySelect = select(attributePanel);
  boundarySelect.setAttribute('aria-label', 'Drawing to use for spatial selection');
  const radiusRow = el('div', null, 'row', attributePanel);
  const radiusInput = input(radiusRow, 'number', '500');
  radiusInput.min = '1';
  radiusInput.max = '100000';
  radiusInput.title = 'Radius in metres';
  const selectionFeedback = el('p', 'Spatial analyses are approximate and use imported features (not visual clusters).', 'small', attributePanel);

  const attrLayer = () => layers.find((l) => l.id === attrLayerId);
  const selectedIndices = () => selectedRows.get(attrLayerId) || new Set();

  function setSelection(indices) {
    const layer = attrLayer();
    if (!layer) return;
    const valid = new Set(indices.filter((i) => Number.isSafeInteger(i) && i >= 0 && i < layer.features.length));
    selectedRows.set(layer.id, valid);
    send('selection', { id: layer.id, indices: [...valid] });
    renderAttributeTable();
  }

  function filteredRows() {
    const layer = attrLayer();
    if (!layer) return [];
    const term = attrQuery.toLowerCase();
    return layer.features.map((f, i) => ({ f, i })).filter(({ f }) => matchesFilter(f, term));
  }

  function renderAttributeTable() {
    if (!layers.some((l) => l.id === attrLayerId)) attrLayerId = layers[0]?.id || '';
    setOptions(attrLayerSelect, layers.map((l) => [l.id, l.name]), attrLayerId);
    setOptions(boundarySelect,
      [['', 'Choose a saved boundary or point…'], ...drawings.map((d) => [d.id, `${d.label} (${d.geometry.type})`])],
      boundarySelect.value || '');

    tableHolder.replaceChildren();
    const layer = attrLayer();
    if (!layer) {
      attrSummary.textContent = 'Import a layer to browse its attributes.';
      return;
    }

    const rows = filteredRows();
    const picked = selectedIndices();
    const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    attrPage = Math.min(attrPage, pageCount - 1);

    attrSummary.textContent =
      `${layer.features.length.toLocaleString()} total · ${rows.length.toLocaleString()} matching · ` +
      `${picked.size.toLocaleString()} selected · page ${attrPage + 1}/${pageCount}. ` +
      `CRS: ${layer.source?.originalCrs || 'EPSG:4326 (inferred / input validated)'}`;

    const keys = [...new Set(layer.features.slice(0, 200).flatMap((f) => Object.keys(f.properties || {})))].slice(0, 7);
    const table = el('table', null, '', tableHolder);
    const head = el('tr', null, '', table);
    for (const h of ['Pick', '#', 'Geom', ...keys]) el('th', h, '', head);

    for (const { f, i } of rows.slice(attrPage * PAGE_SIZE, (attrPage + 1) * PAGE_SIZE)) {
      const tr = el('tr', null, '', table);
      const pickCell = el('td', null, '', tr);
      const pick = input(pickCell, 'checkbox');
      pick.checked = picked.has(i);
      pick.addEventListener('change', () => {
        const next = new Set(selectedIndices());
        if (pick.checked) next.add(i);
        else next.delete(i);
        setSelection([...next]);
      });
      el('td', String(i + 1), '', tr);
      el('td', f.geometry.type, '', tr);
      for (const key of keys) el('td', String(f.properties?.[key] ?? '').slice(0, 140), '', tr);
    }
  }

  attrLayerSelect.addEventListener('change', () => {
    attrLayerId = attrLayerSelect.value;
    attrPage = 0;
    renderAttributeTable();
  });
  attrSearch.addEventListener('input', () => {
    attrQuery = attrSearch.value.slice(0, 120);
    attrPage = 0;
    renderAttributeTable();
  });

  button(tableActions, 'Previous page', () => {
    attrPage = Math.max(0, attrPage - 1);
    renderAttributeTable();
  });
  button(tableActions, 'Next page', () => {
    const lastPage = Math.ceil(filteredRows().length / PAGE_SIZE) - 1;
    attrPage = Math.min(Math.max(0, lastPage), attrPage + 1);
    renderAttributeTable();
  });
  button(tableActions, 'Select all matching', () => setSelection(filteredRows().map((x) => x.i)));
  button(tableActions, 'Clear selection', () => setSelection([]));

  function selectedFeatures(layer) {
    return [...selectedIndices()].sort((a, b) => a - b).map((i) => layer.features[i]);
  }

  button(tableActions, 'Export selected GeoJSON', () => {
    const layer = attrLayer();
    if (!layer) return;
    const features = selectedFeatures(layer);
    if (!features.length) return say('Select features first.', true);
    download(`selected_${stamp()}.geojson`, GisExport.geoJSON([{ ...layer, features }]), 'application/geo+json');
  });
  button(tableActions, 'Export selected CSV', () => {
    const layer = attrLayer();
    if (!layer) return;
    const features = selectedFeatures(layer);
    if (!features.length) return say('Select features first.', true);
    download(`selected_${stamp()}.csv`, GisExport.csv([{ ...layer, features }]), 'text/csv;charset=utf-8');
  });

  const boundaryDrawing = () => drawings.find((x) => String(x.id) === boundarySelect.value);
  const analysisButtons = el('div', null, 'grid', attributePanel);

  button(analysisButtons, 'Select within polygon', () => {
    const d = boundaryDrawing();
    const layer = attrLayer();
    if (!layer || d?.geometry?.type !== 'Polygon') return say('Choose a polygon drawing and a target layer.', true);
    try {
      const hits = Spatial.selectWithin(layer.features, d.geometry);
      setSelection(hits);
      selectionFeedback.textContent = `${hits.length} features intersect or lie within ${d.label}. Approximate geographic analysis.`;
    } catch (e) {
      say(e.message, true);
    }
  });

  button(analysisButtons, 'Select near point', () => {
    const d = boundaryDrawing();
    const layer = attrLayer();
    if (!layer || d?.geometry?.type !== 'Point') return say('Choose a point drawing and a target layer.', true);
    const radius = Number(radiusInput.value);
    if (!Number.isFinite(radius) || radius < 1 || radius > 100000) return say('Radius must be between 1 and 100,000 m.', true);
    try {
      const hits = Spatial.selectNear(layer.features, d.geometry.coordinates, radius);
      setSelection(hits);
      selectionFeedback.textContent = `${hits.length} features within approximately ${radius.toLocaleString()} m of ${d.label}.`;
    } catch (e) {
      say(e.message, true);
    }
  });

  button(analysisButtons, 'Layer QC report', () => {
    const layer = attrLayer();
    if (!layer) return;
    const q = Spatial.qc(layer.features);
    const pairs = q.duplicateCoordinates.map((a) => 'Rows ' + a.join('/')).join('; ');
    selectionFeedback.textContent =
      `QC for ${layer.name}: ${q.points}/${q.total} points, ${q.duplicateCoordinates.length} duplicate coordinate pairs (showing max 20), ` +
      `${q.duplicateIDs.length} duplicate IDs (max 20). ${pairs}`;
  });

  el('p', 'National reference frames (e.g. GRF17) and projected UTM require validated transformations before import; the tool does not relabel those coordinates as WGS 84. Point buffers and geometry tests are approximate. Exported selections contain original geometries, never visual clusters.', 'notice', attributePanel);

  // =====================================================================
  // Export tab
  // =====================================================================
  const exportTab = sections.Export;
  el('h3', 'Export station data and GIS layers', '', exportTab);
  const exportButtons = el('div', null, 'grid', exportTab);

  function download(filename, content, mime = 'text/plain;charset=utf-8') {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    root.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    say(`Created ${filename}. Check browser downloads.`);
  }

  function withStations(fn) {
    if (!stations.length) return say('No station data available yet.', true);
    fn();
  }

  button(exportButtons, 'Stations CSV', () => withStations(() =>
    download(`gnss-cors-stations-${stamp()}.csv`, Core.stationCSV(stations, capturedAt), 'text/csv;charset=utf-8')));
  button(exportButtons, 'Stations GeoJSON', () => withStations(() =>
    download(`gnss-cors-stations-${stamp()}.geojson`, JSON.stringify(Core.stationGeoJSON(stations, capturedAt)), 'application/geo+json')));
  button(exportButtons, 'Health Excel', () => withStations(() =>
    download(`gnss-cors-health-${stamp()}.xlsx`, Excel.writeXlsx(Core.healthReportSheets(stations, capturedAt)))));

  // imported layers plus the drawings as one extra layer
  function allLayers() {
    const drawingFeatures = drawings.map((d) => ({
      type: 'Feature',
      geometry: d.geometry,
      properties: { name: d.label, purpose: d.purpose }
    }));
    return [...layers, { id: DRAWINGS_LAYER_ID, name: 'Drawings', visible: true, style: drawingStyle, features: drawingFeatures }];
  }

  button(exportButtons, 'Layers GeoJSON', () =>
    download(`gnss-cors-layers-${stamp()}.geojson`, GisExport.geoJSON(allLayers()), 'application/geo+json'));
  button(exportButtons, 'Layers CSV', () =>
    download(`gnss-cors-layers-${stamp()}.csv`, GisExport.csv(allLayers()), 'text/csv;charset=utf-8'));
  button(exportButtons, 'Layers KML', () =>
    download(`gnss-cors-layers-${stamp()}.kml`, GisExport.kml(allLayers()), 'application/vnd.google-earth.kml+xml'));
  button(exportButtons, 'Layers KMZ', () =>
    download(`gnss-cors-layers-${stamp()}.kmz`, GisExport.kmz(allLayers())));
  button(exportButtons, 'Layers Shapefile ZIP', () =>
    download(`gnss-cors-layers-${stamp()}.zip`, GisExport.shapefile(allLayers())));

  el('h3', 'Printable map report', '', exportTab);
  el('p', 'Creates a standalone HTML map report with a legend, north arrow and approximate scale bar. Open the downloaded HTML in Chrome and choose Print → Save as PDF. Basemap tiles are not copied.', 'small', exportTab);
  button(exportTab, 'Download printable map report', () => {
    try {
      const items = [...layers];
      if (drawingVisible && drawings.length) {
        items.push({
          id: DRAWINGS_LAYER_ID,
          name: 'Drawings',
          visible: true,
          style: drawingStyle,
          features: drawings.map((d) => ({ geometry: d.geometry, properties: { name: d.label } }))
        });
      }
      download(`GNSS-CORS-map-report-${stamp()}.html`, Spatial.printableHTML(items, drawings), 'text/html;charset=utf-8');
    } catch (e) {
      say(`Map report: ${e.message}`, true);
    }
  });

  el('h3', 'Project workspace', '', exportTab);
  el('p', 'Layers, drawing geometries and styles are automatically saved locally in Chrome. Station health values are not persisted; refresh SensorMap for updated status.', 'small', exportTab);
  const workspaceRow = el('div', null, 'row', exportTab);
  button(workspaceRow, 'Save workspace JSON', () =>
    download(`gnss-cors-workspace-${stamp()}.json`, JSON.stringify(workspaceData(), null, 2), 'application/json'));

  const restoreInput = input(exportTab, 'file');
  restoreInput.accept = '.json';
  restoreInput.setAttribute('aria-label', 'Restore previously exported workspace JSON');
  restoreInput.addEventListener('change', async () => {
    try {
      const f = restoreInput.files?.[0];
      if (!f) return;
      if (f.size > 2200000) throw new Error('Workspace exceeds 2 MB limit.');
      const checked = Core.workspaceSafe(JSON.parse(await f.text()));
      await restoreWorkspace(checked);
      say('Workspace restored. Imported layers and drawings returned to SensorMap.');
    } catch (err) {
      say(`Restore failed: ${err.message}`, true);
    }
  });

  const cleanupRow = el('div', null, 'row', exportTab);
  button(cleanupRow, 'Clear drawings', () => {
    if (drawings.length && confirm(`Delete all ${drawings.length} saved drawings?`)) {
      send('clear');
      say('Drawings cleared. Imported layers were kept.');
    }
  });
  button(cleanupRow, 'Clear imported layers', () => {
    layers = [];
    syncLayers();
    persist();
    renderLayers();
    say('Imported layers cleared.');
  });

  const footer = el('footer', null, '', body);
  el('div', 'Distances/areas use a spherical approximation (not survey-grade). Coordinates assumed WGS84 (EPSG:4326) for export; verify original datum, epoch and height. Sample/density exports represent mapped points or aggregates, never all original records. Data stays on your device.', '', footer);
  el('div', 'Independent tool, not endorsed by GEOSA.', '', footer);

  // =====================================================================
  // Workspace persistence
  // =====================================================================
  function workspaceData() {
    const drawingsLayer = {
      id: DRAWINGS_LAYER_ID,
      name: 'Drawings',
      visible: drawingVisible,
      style: drawingStyle,
      features: drawings.map((d) => ({
        geometry: d.geometry,
        properties: { name: d.label, purpose: d.purpose, toolkit_id: d.id }
      }))
    };
    return { version: 2, modifiedAt: new Date().toISOString(), layers: [...layers, drawingsLayer] };
  }

  function unpackWorkspace(workspace) {
    const drawingsLayer = workspace.layers.find((l) => l.id === DRAWINGS_LAYER_ID);
    layers = workspace.layers.filter((l) => l.id !== DRAWINGS_LAYER_ID);

    drawings = (drawingsLayer?.features || []).map((f, i) => {
      const savedId = f.properties.toolkit_id;
      return {
        id: Number.isSafeInteger(savedId) && savedId > 0 ? savedId : i + 1,
        label: String(f.properties.name || `Drawing ${i + 1}`).slice(0, 80),
        purpose: f.properties.purpose === 'nearest' ? 'nearest' : 'drawing',
        geometry: f.geometry
      };
    });
    // hand-edited files can have clashing ids - renumber if so
    if (new Set(drawings.map((d) => d.id)).size !== drawings.length) {
      drawings.forEach((d, i) => { d.id = i + 1; });
    }

    drawingVisible = drawingsLayer?.visible !== false;
    if (drawingsLayer) Object.assign(drawingStyle, drawingsLayer.style);
  }

  function persist() {
    if (!initialized) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        const data = workspaceData();
        if (JSON.stringify(data).length > 7500000) {
          throw new Error('Local workspace exceeds 7.5 MB; export your workspace before leaving this page.');
        }
        await chrome.storage.local.set({ [STORAGE_KEY]: data });
      } catch (e) {
        say(`Workspace not saved: ${e.message}`, true);
      }
    }, 250);
  }

  async function restoreWorkspace(workspace) {
    unpackWorkspace(workspace);
    refreshDrawings();
    renderLayers();
    send('restoreDrawings', { drawings });
    syncLayers();
    persist();
  }

  async function loadSavedWorkspace() {
    try {
      const saved = await chrome.storage.local.get(STORAGE_KEY);
      if (saved[STORAGE_KEY]) unpackWorkspace(Core.workspaceSafe(saved[STORAGE_KEY]));
    } catch (e) {
      say(`Workspace load warning: ${e.message}`, true);
    }
    initialized = true;
    refreshDrawings();
    renderLayers();
    send('restoreDrawings', { drawings });
    syncLayers();
    send('snapshot');
  }

  // =====================================================================
  // Messages from bridge.js
  // =====================================================================
  function onSnapshot(msg) {
    if (!['EPSG:3857', 'EPSG:900913', 'EPSG:4326'].includes(msg.projection)) throw new Error('Unsupported projection.');

    const next = Core.stations(msg.stations);
    connected = true;
    Object.values(modeButtons).forEach((b) => { b.disabled = false; });

    const validTime = typeof msg.capturedAt === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(msg.capturedAt);
    capturedAt = validTime ? msg.capturedAt : new Date().toISOString();

    const signature = JSON.stringify(next);
    stations = next;

    // only rebuild the station lists when something actually changed
    if (signature !== lastStationSignature) {
      lastStationSignature = signature;
      filterStations();

      const previousB = pairSelect.value;
      setOptions(pairSelect, stations.map((s) => [s.code, s.code]), previousB);
      if (!pairSelect.value && stations.length > 1) pairSelect.selectedIndex = 1;
      renderHealth();

      if (selectedDrawing !== null) {
        const d = drawings.find((x) => x.id === selectedDrawing);
        if (d?.purpose === 'nearest') showDrawing(d);
      }
    }

    updateLegend();
    stationCount.textContent = `${stations.length} stations · captured ${new Date(capturedAt).toLocaleTimeString()}`;
    say(stations.length ? `Connected: ${stations.length} CORS stations. Workspace ready.` : 'Map connected; awaiting stations.');
  }

  function onDrawing(msg) {
    if (!Number.isSafeInteger(msg.id) || msg.id <= 0 || drawings.some((d) => d.id === msg.id) || drawings.length >= 200) {
      throw new Error('Invalid drawing identifier or limit reached.');
    }
    drawings.push({
      id: msg.id,
      label: String(msg.label || `Drawing ${msg.id}`).slice(0, 80),
      purpose: msg.purpose === 'nearest' ? 'nearest' : 'drawing',
      geometry: Core.geometry(msg.geometry)
    });
    refreshDrawings();
    persist();
    switchTab('Draw');
    say('Drawing added and saved locally.');
  }

  let recentMessages = [];

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== ORIGIN) return;

    const msg = event.data;
    if (!msg || msg.channel !== CHANNEL || msg.direction !== 'to-ui' || typeof msg.type !== 'string') return;

    // rate limit: 50 messages per second
    const now = Date.now();
    recentMessages = recentMessages.filter((t) => now - t < 1000);
    if (recentMessages.length >= 50) return;
    recentMessages.push(now);

    try {
      switch (msg.type) {
        case 'snapshot':
          onSnapshot(msg);
          break;

        case 'mapZoom':
          if (Number.isFinite(msg.zoom)) {
            mapZoom = msg.zoom;
            updateLegend();
          }
          break;

        case 'mode':
          if (['browse', 'line', 'polygon', 'point', 'nearest'].includes(msg.mode)) {
            mode = msg.mode;
            for (const [key, b] of Object.entries(modeButtons)) b.classList.toggle('active', mode === key);
            finishBtn.disabled = !['line', 'polygon'].includes(mode);
          }
          break;

        case 'drawing':
          onDrawing(msg);
          break;

        case 'removed':
          drawings = drawings.filter((d) => d.id !== msg.id);
          refreshDrawings();
          persist();
          break;

        case 'cleared':
          drawings = [];
          refreshDrawings();
          persist();
          break;

        case 'error':
          say(typeof msg.message === 'string' ? msg.message : 'Map operation failed.', true);
          break;
      }
    } catch (e) {
      // tell the map to drop a drawing we refused, so the two sides stay in sync
      if (msg.type === 'drawing' && Number.isSafeInteger(msg.id)) send('reject', { id: msg.id });
      say(e.message, true);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.isTrusted && e.key === 'Escape' && mode !== 'browse') {
      send('mode', { mode: 'browse' });
      say('Sketch cancelled.');
    }
  });

  loadSavedWorkspace();

  // keep asking for stations until the map answers (gives up after ~6 minutes)
  let attempts = 0;
  const pollTimer = setInterval(() => {
    if (connected && stations.length) {
      clearInterval(pollTimer);
      return;
    }
    if (++attempts > 180) {
      clearInterval(pollTimer);
      if (!connected) say('Map connection unavailable. Click the Chrome extension icon to retry.', true);
      return;
    }
    send('snapshot');
  }, 2000);
})();
