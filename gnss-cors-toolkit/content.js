// the panel (isolated world). UI lives in a shadow root, talks to bridge.js with postMessage,
// workspace saved in chrome.storage.local. no network calls at all
(() => {
  "use strict";

  // any site, as long as the page path ends with /Map/SensorMap.aspx
  if(!/^https?:$/.test(location.protocol) ||
      !location.pathname.toLowerCase().endsWith('/map/sensormap.aspx') ||
      window.top !== window) {
    return;
  }

  const C = globalThis.GnssCorsCore;
  let XL = globalThis.GnssCorsExcel;
  const BIG = globalThis.GnssCorsLargeImport;
  let GisExp = globalThis.GnssCorsGisExport;
  const GisImp = globalThis.GnssCorsGisImport;
  const SP = globalThis.GnssCorsSpatial;
  const LEG = globalThis.GnssCorsLegend;
  if (!C || !XL || !BIG || !GisExp || !GisImp || !SP || !LEG) return;

  // injected twice (toolbar btn)? just show the panel again
  if(typeof globalThis.__gnssCorsRestorePanel === "function"){
    globalThis.__gnssCorsRestorePanel();
    return;
  }
  if (document.getElementById("gnss-cors-toolkit")) return;

  const CHANNEL = 'gnss-cors-toolkit-v2';
  const ORIGIN = location.origin;
  const STORE_KEY = 'gnssCorsWorkspaceV2';
  let DRAW_ID = 'toolkit_drawings';
  const PAGE = 40;

  // state
  let stations = [];
  let drawings = [];
  let layers = [];
  let capturedAt = '';
  let mode = 'browse';
  let connected = false;
  let selCode = "";
  let initialized = false;
  let currentFile = "";
  let inspected = null;
  let ticketNo = 0; // ++ on every import so old async results get ignored
  let selDrawing = null;
  let lastSig = '';
  let saveTimer = null;
  let mapZoom = null;

  const selRows = new Map(); // layer id -> Set of feature indexes
  let attrPage = 0;
  let attrQuery = '';
  let attrLayerID = '';

  const drawingStyle = { color: "#087e70", width: 3, opacity: 0.85 };
  let drawingVisible = true;

  let host = document.createElement('aside');
  host.id = 'gnss-cors-toolkit';

  function restorePanel(){
    const target = document.body || document.documentElement;
    if(target && !host.isConnected) target.append(host);
    host.style.display = "block";
  }
  restorePanel();
  globalThis.__gnssCorsRestorePanel = restorePanel;

  // sensormap sometimes rebuilds the body, so put panel back if its gone
  new MutationObserver(() => {
    if(!host.isConnected) restorePanel();
  }).observe(document.documentElement,{ childList: true, subtree: true });

  const root = host.attachShadow({ mode: 'open' });
  const css = document.createElement('style');
  css.textContent = `
    :host{all:initial;position:fixed;top:66px;right:15px;z-index:2147483646;pointer-events:auto;color:#1d3e3b;font:13px/1.42 system-ui,-apple-system,Segoe UI,sans-serif;color-scheme:light}
    *,*:before,*:after{box-sizing:border-box}
    .panel{width:392px;max-width:calc(100vw - 20px);background:#fff;border:1px solid #b9d6ce;border-radius:15px;box-shadow:0 12px 35px #142e3340;overflow:hidden}
    header{display:flex;align-items:center;gap:8px;background:#104C4D;color:#FFF;padding:12px 14px}
    h2{font-size:15px;font-weight:750;margin:0}
    header small{display:block;color:#b9e5d9;font-size:10px;margin-top:2px}
    header .developer-byline{display:block;color:#d0f0e8;font-size:10px;font-weight:600;margin-top:3px}
    header button{margin-left:auto;color:#fff;background:#ffffff20;border-color:#fff4;min-width:34px}
    .tabs{display:flex;align-items:center;padding:7px;gap:4px;background:#edf5f2;border-bottom:1px solid #d9e9e4;overflow:auto}
    .tabs button{font-size:11px;flex:1;white-space:nowrap;padding:6px 3px;min-height:29px;border-radius:6px}
    .tabs button.active{background:#097B71;color:#fff;border-color:#097b71}
    .body{padding:12px 14px;max-height:calc(100vh - 185px);overflow:auto}
    .body[hidden],.section[hidden],[hidden]{display:none!important}
    .status{padding:8px 10px;background:#eaf6f0;color:#256655;font-size:11px;margin:0 0 10px;border-radius:7px}
    .status.error{background:#FFF1E8;color:#8D4C2B}
    h3{font-size:12px;letter-spacing:.4px;color:#1f655b;margin:12px 0 7px}
    label{display:block;font-size:11px;font-weight:650;margin:8px 0 4px}
    button,input,select{font:inherit;color:#173d37;background:#fff;border:1px solid #bcd1ca;border-radius:7px;min-height:33px;padding:6px 8px}
    button{cursor:pointer}
    button:hover{background:#e6f6ef}
    button:disabled{cursor:default;opacity:.48}
    button.active{background:#047D70;color:#fff;border-color:#047D70}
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
    .value{font-size:22px;font-weight:750;color:#06756B}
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
    .notice{font-size:10px;color:#6C6B51;background:#FEF9E9;border-radius:7px;padding:8px;margin:8px 0}
    footer{border-top:1px solid #e4ece7;font-size:10px;color:#647d76;padding-top:9px;margin-top:13px}
    .map-legend{position:fixed;left:15px;bottom:15px;width:300px;max-width:calc(100vw - 30px);background:white;border:1px solid #b4d6cb;box-shadow:0 8px 27px #102a2c3b;border-radius:12px;overflow:hidden;font-size:11px;max-height:min(65vh,540px);display:flex;flex-direction:column}
    .map-legend .legend-header{background:#104c4D;color:#fff;padding:7px 10px;display:flex;align-items:center;gap:7px;justify-content:space-between;font-weight:700}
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
    .legend-icon.cluster{width:28px;height:25px;border:2px solid White;background:#064D57;box-shadow:0 0 0 1px #99b3aa}
    .legend-content hr{border:0;border-top:1px solid #e3ede9;margin:7px 0}
    @media(max-height:600px){:host{top:8px}.body{max-height:calc(100vh - 115px)}}
  `;
  root.append(css);

  // dom helpers
  function el(tag,text = '', cls = "", parent = null) {
    const node = document.createElement(tag);
    if (text !== null) node.textContent = text;
    if (cls) node.className = cls;
    if (parent) parent.append(node);
    return node;
  }

  function button(parent, text,onClick, cls = "") {
    const b = el('button', text, cls, parent);
    b.type = 'button';
    b.addEventListener('click', (e) => {
      if(e.isTrusted) onClick(); // only real clicks, not page scripts
    });
    return b;
  }

  let label = (parent, text) => el('label', text, '', parent);

  function input(parent,type = 'text', value = '') {
    let node = el('input', "", '', parent);
    node.type = type;
    if (value) node.value = value;
    return node;
  }

  function setOpts(selectEl, options, value) {
    selectEl.replaceChildren();
    for(const [v, text] of options){
      let opt = el('option', text, '', selectEl);
      opt.value = String(v);
    }
    selectEl.value = value;
  }

  function select(parent, options = [], value = '') {
    const node = el("select", '', '', parent);
    setOpts(node, options, value);
    return node;
  }

  function send(type, payload = {}){
    window.postMessage({ channel: CHANNEL, direction: 'to-map', type, ...payload }, ORIGIN);
  }

  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

  const panel = el('section', null, "panel", root);
  panel.setAttribute("aria-label",'GNSS CORS Map Toolkit GIS toolbar');

  const header = el('header', null, '', panel);
  const hdrTitle = el('div', null, '', header);
  el('h2', 'GNSS CORS Map Toolkit 0.4.2', '',hdrTitle);
  el('small', "Measure · CORS health · import · layers · export", '', hdrTitle);
  el('span', 'Developed by Abdulwasiu Salawu', 'developer-byline', hdrTitle);

  const collapse = button(header, "−", () => {
    const closing = !body.hidden;
    body.hidden = closing;
    tabs.hidden = closing;
    collapse.textContent = closing ? '+' : '−';
    if(closing) send("mode", { mode: 'browse' });
  });
  collapse.title = 'Collapse toolbar';

  let tabs = el('nav', null, 'tabs', panel);
  const tabButtons = {};
  const body = el("div", null, 'body', panel);

  const status = el("div", 'Waiting for SensorMap…','status',body);
  status.setAttribute("role", "status");
  status.setAttribute('aria-live', 'polite');

  function say(text, isError = false){
    status.textContent = String(text).slice(0, 260);
    status.className = isError ? "status error" : "status";
  }

  // legend - stays on map even if toolbar is collapsed
  let legendBox = el('section', null,'map-legend', root);
  legendBox.setAttribute("aria-label", "Map legend");
  const legendHdr = el('div', null, 'legend-header', legendBox);
  el("span", 'Map legend · Toolkit + SensorMap', '', legendHdr);
  const legendToggle = button(legendHdr, 'Hide', () => {
    legendContent.hidden = !legendContent.hidden;
    legendToggle.textContent = legendContent.hidden ? 'Show' : "Hide";
    legendToggle.setAttribute('aria-expanded',String(!legendContent.hidden));
  });
  const legendContent = el('div', null, "legend-content", legendBox);
  legendToggle.setAttribute('aria-expanded', "true");

  function legendRow(parent,type, color, title, tooltip = '') {
    const row = el('div', null, "legend-entry", parent);
    const icon = el('span', null, `legend-icon ${type || ""}`, row);

    if(type === 'line') {
      icon.style.borderTopColor = color;
    } else if(type === "polygon"){
      icon.style.borderColor = color;
      icon.style.backgroundColor = color + '33';
    } else {
      icon.style.backgroundColor = color;
    }
    if (type === 'cluster') icon.textContent = '12';

    const text = el('span', title, 'legend-text', row);
    if(tooltip) text.title = tooltip;
    return row;
  }

  const note = (text) => el('div', text,"legend-note", legendContent);
  let grp = (text) => el('div', text, 'legend-group', legendContent);
  const iconOf = (type,pointIcon) => (type === 'LineString' ? 'line' : type === "Polygon" ? 'polygon' : pointIcon);
  const TypeName = (type) => (type === "LineString" ? "Line" : type);

  function updateLegend() {
    const data = LEG.build({ layers, drawings,drawingStyle,drawingVisible, stations, capturedAt,zoom: mapZoom });
    const fmt = LEG.formatCount;
    legendContent.replaceChildren();

    // sensorMap's own stations
    grp('Native SensorMap CORS stations');
    note('Native station marker colors belong to SensorMap; this extension does not assign or interpret them. Click a station or consult the site legend.');
    const total = data.native.stationCount;
    note(total ? `${fmt(total)} stations read · sensor health data (not pin colors)` : 'Station status data not yet available.');
    if(total) {
      for(let code of [1, 2, 3, 0]) {
        const count = data.native.counts[code];
        if (count) legendRow(legendContent, '', '#718c8a', `${code} · ${LEG.STATUS_LABELS[code]} — ${fmt(count)}`);
      }
      if(data.native.counts.unknown){
        legendRow(legendContent, '', "#718c8a", `Unknown health — ${fmt(data.native.counts.unknown)}`);
      }
      if(data.native.capturedAt) note(`Snapshot read: ${new Date(data.native.capturedAt).toLocaleString()}`);
    }

    // imported layers
    el("hr", null, '', legendContent);
    grp('Imported layers (visible only)');
    if(!data.layers.length) note('No imported layers currently visible.');

    for (const layer of data.layers) {
      grp(`${layer.name} · ${fmt(layer.count)} shown`);
      for(const type of ['Point', 'LineString', "Polygon"]) {
        let count = layer.types[type];
        if(count) legendRow(legendContent, iconOf(type, layer.marker),layer.color, `${TypeName(type)} · ${fmt(count)}`);
      }

      if(layer.statusColumn){
        note(`Color by ${layer.statusColumn}:`);
        for(const code of [1, 2, 3, 0]) {
          if (layer.statusCounts[code]) {
            legendRow(legendContent, layer.marker, LEG.STATUS_COLORS[code],
              `${code} · ${LEG.STATUS_LABELS[code]} (${fmt(layer.statusCounts[code])})`);
          }
        }
        if (layer.statusCounts.unknown){
          legendRow(legendContent, layer.marker, layer.color,`Other / missing values (${fmt(layer.statusCounts.unknown)})`);
        }
      }

      if(layer.cluster) legendRow(legendContent, 'cluster', data.clustering.color, '12 = 12 points grouped at this zoom');
      if (layer.sampled) note(`Sampled: ${fmt(layer.total)} of ${fmt(layer.totalValid)} source records mapped.`);
      if(layer.aggregated) note('Density aggregates: original points are not preserved as individual features.');

      const imported = layer.importedAt ? ' · Imported: ' + new Date(layer.importedAt).toLocaleDateString() : '';
      note(`Source: ${layer.sourceName} · CRS: ${layer.crs}${imported}`);
    }

    // drawings
    el('hr', null, "", legendContent);
    grp("Drawings");
    if (!data.drawings.visible) {
      note('Hidden');
    } else if(!data.drawings.total) {
      note("No drawings currently shown.");
    } else {
      for (const type of ['Point', "LineString", "Polygon"]) {
        const count = data.drawings.types[type];
        if(count) legendRow(legendContent, iconOf(type,""), data.drawings.color, `${TypeName(type)} · ${fmt(count)}`);
      }
    }
  }
  updateLegend();

  const sections = {};
  for(let name of ['Draw','CORS', 'Health', 'Layers', "Export"]) {
    tabButtons[name] = button(tabs, name, () => showTab(name));
    sections[name] = el('section', null, 'section', body);
  }

  function showTab(name) {
    for (const [key, section] of Object.entries(sections)){
      section.hidden = key !== name;
      tabButtons[key].classList.toggle('active', key === name);
    }
  }
  showTab('Draw');

  // ===== DRAW TAB =====
  const DrawTab = sections.Draw;
  el("h3", "Measure and digitize on SensorMap", '', DrawTab);

  const modesBox = el('div', null, "grid", DrawTab);
  const modeBtns = {};
  const HINTS = {
    line: "Click each vertex along the line; double-click the last or press Finish.",
    polygon: 'Click around the boundary; double-click or press Finish.',
    point: 'Click the map to create a point.',
    nearest: "Click any project location to find the closest CORS stations."
  };
  const MODE_LABELS = [
    ['line', 'Trace multi-point line'],
    ['polygon', 'Draw polygon / area'],
    ["point", "Add point"],
    ['nearest', 'Nearest 5 CORS']
  ];
  for(const [id, text] of MODE_LABELS) {
    modeBtns[id] = button(modesBox, text, () => {
      send('mode', { mode: id });
      say(HINTS[id]);
    });
    modeBtns[id].disabled = true; // enabled once the map answers
  }

  const sketchBtns = el('div',null, 'row',DrawTab);
  const FinishBtn = button(sketchBtns,"Finish", () => send('finish'));
  FinishBtn.disabled = true;
  button(sketchBtns, 'Undo', () => send("undo"));
  button(sketchBtns, "Browse", () => {
    send("mode", { mode: "browse" });
    say("Browse mode enabled.");
  });
  el('p', 'Click successive vertices to trace roads or corridors. Automatic road snapping is not included.', "small",DrawTab);

  const resBox = el('div', null, 'result', DrawTab);
  el("div", 'Selected measurement', 'small', resBox);
  let resVal = el('div', '—', 'value',resBox);
  const resDetail = el('div', "Draw or import a point, line or polygon.", 'detail', resBox);
  const segBox = el("details", null, '', resBox);
  el('summary','Segment lengths', '', segBox);
  const segList = el('ol', null, '', segBox);
  segBox.hidden = true;

  let drawSel = select(DrawTab);
  drawSel.hidden = true;
  drawSel.setAttribute('aria-label', "Saved drawings");
  const drawCnt = el('div', 'No saved drawings.', "count",DrawTab);
  const nearList = el('div', null, '', DrawTab);

  let zoomTo = (s) => send('zoom', { point: [s.lon, s.lat] });

  function showDrawing(d) {
    selDrawing = d.id;
    drawSel.value = String(d.id);
    let m = C.metrics(d.geometry);

    nearList.replaceChildren();
    segList.replaceChildren();
    segBox.hidden = !m.segmentsM.length;
    for(const len of m.segmentsM) el("li", C.lengthLabel(len), '', segList);

    if (d.geometry.type === 'Point'){
      const [lon, lat] = d.geometry.coordinates;
      resVal.textContent = 'Point';
      resDetail.textContent = `${d.label}\nLatitude ${lat.toFixed(8)}°\nLongitude ${lon.toFixed(8)}°`;
    } else {
      const isLine = m.areaM2 === null;
      resVal.textContent = isLine ? C.lengthLabel(m.lengthM) : C.areaLabel(m.areaM2);
      let extra = isLine ? '' : ` · Perimeter ${C.lengthLabel(m.lengthM)} · ${(m.areaM2 / 10000).toFixed(3)} ha`;
      resDetail.textContent = `${d.label}\n${m.vertices} vertices${extra}`;
    }

    if (d.purpose === 'nearest') {
      el("h3", 'Nearest stations', "", nearList);
      if(!stations.length) {
        el('p', 'Station data not loaded.', 'small', nearList);
      } else {
        for(const s of C.nearest(d.geometry.coordinates, stations)) {
          button(nearList, `${s.code} · ${C.lengthLabel(s.distanceM)}`,() => zoomTo(s), 'nearest');
        }
      }
    }
  }

  drawSel.addEventListener('change', () => {
    const d = drawings.find((x) => String(x.id) === drawSel.value);
    if (d) showDrawing(d);
  });

  function refreshDrawings() {
    updateLegend();
    drawCnt.textContent = `${drawings.length} saved drawing(s) · automatically saved on this device`;
    setOpts(drawSel, drawings.map((d) => [d.id, d.label]));
    drawSel.hidden = !drawings.length;

    const current = drawings.find((d) => d.id === selDrawing) || drawings.at(-1);
    if(current){
      showDrawing(current);
    } else {
      selDrawing = null;
      resVal.textContent = '—';
      resDetail.textContent = 'Draw or import a point, line or polygon.';
      segBox.hidden = true;
      nearList.replaceChildren();
    }
    renderLayers();
  }

  const curDrawing = () => drawings.find((x) => x.id === selDrawing);

  // only touch the selected drawing here, no reset-all by accident
  el('h3', "Manage saved drawings",'', DrawTab);
  const drawTools = el('div', null, 'grid', DrawTab);

  button(drawTools, 'Rename selected', () => {
    const d = curDrawing();
    if (!d) return say('Select a saved drawing first.', true);
    let name = prompt('Rename drawing', d.label);
    if(name === null) return;
    const trimmed = name.trim().slice(0, 80);
    if(!trimmed) return say('Drawing name cannot be empty.', true);
    d.label = trimmed;
    refreshDrawings();
    persist();
    say('Drawing renamed.');
  });

  button(drawTools, 'Delete selected', () => {
    const d = curDrawing();
    if (!d) return say('Select a saved drawing first.', true);
    if (confirm(`Delete drawing “${d.label}”?`)){
      send("removeDrawing", { id: d.id });
      say('Deleting selected drawing…');
    }
  });

  button(drawTools, "Clear all drawings", () => {
    if (!drawings.length) return say("There are no drawings to clear.");
    if(confirm(`Delete all ${drawings.length} saved drawings? This cannot be undone.`)) send('clear');
  });

  const bufRow = el('div', null, "row",DrawTab);
  let bufMetres = input(bufRow, 'number', '500');
  bufMetres.min = '1';
  bufMetres.max = '100000';
  bufMetres.step = '1';
  bufMetres.title = 'Point buffer radius in metres';

  button(bufRow, 'Buffer selected point', () => {
    const d = curDrawing();
    if (d?.geometry?.type !== 'Point') return say('Select an existing point drawing first.', true);
    try {
      const radius = Number(bufMetres.value);
      const geometry = SP.bufferPoint(d.geometry.coordinates, radius);
      send('addGeometry', { geometry, label: `Buffer ${radius} m around ${d.label}` });
      say("Creating approximate geodesic point buffer…");
    } catch (e){
      say(e.message, true);
    }
  });
  el("p", 'For a point buffer select a point in Saved drawings. Distances are approximate; not legal survey boundaries.', 'small', DrawTab);

  // ===== CORS TAB =====
  const CorsTab = sections.CORS;
  el("h3", 'SensorMap stations', '',CorsTab);
  let stationCount = el('div', 'Waiting for stations…', "count", CorsTab);

  label(CorsTab, 'Station code or name');
  const stSearch = input(CorsTab,"search");
  stSearch.placeholder = 'Search QS01, RY, etc.';

  label(CorsTab,"Filter by sensor health code");
  let hFilter = select(CorsTab, [
    ['all', 'All codes'],
    ['0', "Code 0 (unspecified)"],
    ['1', "Active (1)"],
    ['2', "Communication / Latency Issues (2)"],
    ['3','No data received (3)'],
    ['unknown', "Unknown"]
  ], "all");

  const stationSel = select(CorsTab);
  stationSel.size = 5;
  stationSel.setAttribute('aria-label', 'Station A');
  let stInfo = el('div', null, 'detail',CorsTab);

  const stRow = el('div', null,'row',CorsTab);
  button(stRow, 'Zoom to station', () => {
    const s = curStation();
    if(s) zoomTo(s);
  });
  button(stRow, 'Refresh', () => {
    send("snapshot");
    say('Requesting station data from the map…');
  });

  label(CorsTab, 'Measure between stations A and B');
  const pairSel = select(CorsTab);
  let pairRow = el('div',null, 'row',CorsTab);
  button(pairRow, 'Measure A → B', () => {
    if(stationSel.value === pairSel.value) return say("Choose two different stations.",true);
    send('pair', { a: stationSel.value,b: pairSel.value });
    showTab('Draw');
  });
  button(pairRow, 'Nearest to A', () => {
    let a = curStation();
    if (!a) return;
    say('Nearest stations to ' + a.code);
    showNearest([a.lon, a.lat],a.code);
  });

  const nearBox = el('div', null, '', CorsTab);

  function showNearest(point,excludeCode = null) {
    nearBox.replaceChildren();
    if (!stations.length) return;
    el('h3', 'Nearest five stations', '', nearBox);
    let others = stations.filter((x) => x.code !== excludeCode);
    for (const s of C.nearest(point, others)) {
      button(nearBox, `${s.code} · ${C.lengthLabel(s.distanceM)}`, () => zoomTo(s), "nearest");
    }
  }

  const sensorOf = (s) => s.statuses.sensor ?? s.health;

  function curStation() {
    return stations.find((s) => s.code === stationSel.value);
  }

  function stationDetail() {
    const s = curStation();
    selCode = s?.code || '';
    if(!s){
      stInfo.textContent = '';
      return;
    }
    stInfo.textContent =
      `${s.code} · ${s.receiver}\n` +
      `${s.lat.toFixed(8)}°, ${s.lon.toFixed(8)}°\n` +
      `Height as reported: ${s.height ?? '—'} · Sensor: ${C.healthLabel(sensorOf(s))} (code ${sensorOf(s) ?? '—'})`;
  }

  function filterStations() {
    const query = stSearch.value.trim().toLowerCase();
    let code = hFilter.value;

    const list = stations.filter((s) => {
      if (!(s.code + ' ' + s.name).toLowerCase().includes(query)) return false;
      if(code === 'all') return true;
      if (code === "unknown") return sensorOf(s) == null;
      return String(sensorOf(s)) === code;
    });

    setOpts(stationSel, list.map((s) => [s.code, s.code === s.name ? s.code : `${s.code} · ${s.name}`]), selCode);
    if(!stationSel.value && list.length) stationSel.selectedIndex = 0;
    stationDetail();
  }

  stSearch.addEventListener("input", filterStations);
  hFilter.addEventListener('change', filterStations);
  stationSel.addEventListener('change',stationDetail);

  // ===== HEALTH =====
  const HealthTab = sections.Health;
  el('h3', 'Live station health snapshot', '', HealthTab);
  let hCards = el("div", null, 'cards',HealthTab);
  const hTime = el('div','No station data received.', "small", HealthTab);
  el('p', "Status categories: 1 = Active; 2 = Communication / Latency Issues; 3 = No data received. Code 0 has no assigned meaning here; it and missing values are counted separately. These are not numeric scores.", 'notice', HealthTab);
  const hTable = el('div', null, 'table-scroll', HealthTab);
  el("h3", 'Receivers', "", HealthTab);
  const recvTable = el('div', null, 'table-scroll',HealthTab);

  button(HealthTab, 'Export Excel health report (.xlsx)', () => {
    if(!stations.length) return say('Station data is not loaded.', true);
    download(`gnss-cors-health-${stamp()}.xlsx`, XL.writeXlsx(C.healthReportSheets(stations, capturedAt)));
  });

  function renderHealth(){
    hCards.replaceChildren();
    hTable.replaceChildren();
    recvTable.replaceChildren();
    if (!stations.length) return;

    const summary = C.healthSummary(stations);
    let sensor = summary.byIndicator[0];
    const cards = [
      [summary.stationCount, 'Stations'],
      [sensor.counts[1], 'Active (1)'],
      [sensor.counts[2], "Comm / Latency (2)"],
      [sensor.counts[3], "No data (3)"]
    ];
    for (const [value, caption] of cards) {
      let card = el("div", null, 'card', hCards);
      el('b', String(value), "",card);
      el('span', caption, "", card);
    }
    hTime.textContent = `Last read: ${new Date(capturedAt).toLocaleString()} · Snapshot only`;

    const table = el("table", null, '', hTable);
    const headRow = el('tr', null, "", table);
    for(const h of ['Indicator', '0 (unspecified)', 'Active (1)', 'Comm / Latency (2)', 'No data (3)', "Unknown"]) {
      el("th", h, '', headRow);
    }
    for (const e of summary.byIndicator){
      const row = el('tr', null, '', table);
      for (const v of [e.name, e.counts[0], e.counts[1],e.counts[2], e.counts[3], e.counts.unknown]) {
        el("td",String(v), '', row);
      }
    }

    const recTable = el('table', null, "", recvTable);
    const recHead = el("tr", null, '', recTable);
    el('th', 'Receiver', '', recHead);
    el('th', "Count", '', recHead);
    for (const [receiver, count] of Object.entries(summary.receivers)){
      const row = el("tr", null, "", recTable);
      el('td', receiver, '',row);
      el("td", String(count), "", row);
    }
  }

  // ===== LAYERS: import =====
  const LayersTab = sections.Layers;
  el('h3', 'Import GIS files and tables', '', LayersTab);

  let fileInp = input(LayersTab, "file");
  fileInp.accept = ".csv,.txt,.xlsx,.kml,.kmz,.zip,.shp,.dbf,.prj,.cpg";
  fileInp.multiple = true;
  fileInp.setAttribute("aria-label", 'Choose CSV, TXT, XLSX, KML, KMZ or a zipped Shapefile; loose Shapefile components can be selected together');
  let fileTxt = el("p", 'CSV/TXT/XLSX, KML, KMZ, Shapefile ZIP, or loose SHP + PRJ (+ DBF). Up to 64 MiB per file. All processing stays in Chrome.', "small", LayersTab);

  const sheetBox = el('div', null,'', LayersTab);
  sheetBox.hidden = true;
  label(sheetBox, 'Excel worksheet');
  const sheetSel = select(sheetBox);

  label(LayersTab, 'New layer name');
  let layerNameInp = input(LayersTab, "text");
  layerNameInp.maxLength = 80;
  layerNameInp.placeholder = 'Survey control / pipeline / boundary';

  const coordBox = el('div', null,"grid", LayersTab);
  const latWrap = el('div', null, "", coordBox);
  const lonWrap = el('div', null, '', coordBox);
  label(latWrap, 'Latitude column');
  let latSel = select(latWrap);
  label(lonWrap,"Longitude column");
  const lonSel = select(lonWrap);

  const geomBox = el("div", null, 'grid', LayersTab);
  let geomWrap = el('div', null, '', geomBox);
  const nameWrap = el("div", null, "", geomBox);
  label(geomWrap, 'Geometry type');
  const geomSel = select(geomWrap, [["Point", 'Points'], ['LineString', 'Polyline'],['Polygon', 'Polygon']],"Point");
  label(nameWrap, 'Label column (None means no labels)');
  const nameSel = select(nameWrap);

  label(LayersTab, 'Coordinate reference system of tabular input');
  const crsSel = select(LayersTab, [
    ['EPSG:4326', 'WGS 84 geographic (EPSG:4326), degrees'],
    ["EPSG:3857", 'Web Mercator (EPSG:3857), X/Y metres']
  ], 'EPSG:4326');

  label(LayersTab,'Large point dataset display');
  const displaySel = select(LayersTab, [
    ['sample',"Individual points (up to 10,000; sampled above)"],
    ['density', 'Density grid — all valid points counted']
  ], "sample");
  geomSel.addEventListener('change', () => {
    displaySel.disabled = geomSel.value !== "Point";
  });

  let grpBox = el("div", null, 'grid', LayersTab);
  const groupWrap = el("div", null, '', grpBox);
  const orderWrap = el('div',null, '', grpBox);
  label(groupWrap,"Line/polygon ID column");
  const grpSel = select(groupWrap);
  label(orderWrap, 'Vertex order column');
  const ordSel = select(orderWrap);

  el('p',
    'Choose source CRS for tables. EPSG:3857 X/Y can be converted to WGS 84 for display; projected Saudi UTM and ' +
    "datum-shifted national reference frame (GRF17) inputs are not yet supported and must be converted externally. " +
    'KML and KMZ are geographic WGS 84. Tabular coordinates are assumed WGS 84 decimal degrees unless EPSG:3857 is selected. ' +
    'Up to 10,000 individual points are retained; larger files are sampled unless density mode is selected. KML/KMZ use WGS 84. ' +
    "Shapefile import requires a WGS 84 geographic .prj; projected CRSs are refused (no silent reprojection). " +
    "Complex polygon holes and unsupported geometries are skipped with a warning. Exports include mapped features, not omitted samples.",
    "notice",LayersTab);

  const importRow = el('div', null, 'row', LayersTab);
  let AddBtn = button(importRow, 'Create layer from data', () => addTableLayer());
  AddBtn.disabled = true;
  const progressTxt = el("p", '', 'small', LayersTab);
  progressTxt.setAttribute('aria-live', 'polite');

  const INPUT_RE = /\.(shp|kml|kmz|zip|csv|txt|xlsx)$/i;
  let pickFile = () => Array.from(fileInp.files || []).find((x) => INPUT_RE.test(x.name)) || fileInp.files?.[0];
  const newId = () => `layer_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

  fileInp.addEventListener('change', async () => {
    const ticket = ++ticketNo;
    AddBtn.disabled = true;
    inspected = null;

    const f = pickFile();
    if (!f) return;

    let isGis = GisImp.isGIS(f.name);
    sheetBox.hidden = isGis;
    coordBox.hidden = isGis;
    geomBox.hidden = isGis;
    grpBox.hidden = isGis;
    displaySel.disabled = isGis || geomSel.value !== 'Point';

    try {
      if (isGis) {
        GisImp.checkFile(f);
        currentFile = f.name;
        layerNameInp.value = f.name.replace(/\.(kml|kmz|zip|shp)$/i, "").slice(0, 70);
        fileTxt.textContent = `${f.name} selected. Click Import GIS layer. For loose .shp, select its .prj and optional .dbf/.cpg together.`;
        AddBtn.textContent = 'Import GIS layer';
        AddBtn.disabled = false;
        say("GIS file selected; imported features will use their existing geometry.");
        return;
      }

      if (!/\.(csv|txt|xlsx)$/i.test(f.name)) {
        throw Error('For a loose shapefile, select the .shp file first along with its .prj and optional .dbf/.cpg.');
      }

      AddBtn.textContent = "Create layer from data";
      BIG.checkFile(f);
      currentFile = f.name;
      layerNameInp.value = f.name.replace(/\.(csv|txt|xlsx)$/i, '').slice(0, 70);
      fileTxt.textContent = `Reading ${f.name} (${(f.size / 1048576).toFixed(2)} MiB) …`;

      let info = await BIG.inspect(f, 0);
      if (ticket !== ticketNo) return;

      inspected = info;
      sheetBox.hidden = info.sheets.length < 2;
      setOpts(sheetSel, info.sheets.map((s, i) => [i, s.name]), "0");
      fillColumns();
      say(`${f.name} ready. Select coordinate columns and map geometry.`);
    } catch(err){
      if(ticket !== ticketNo) return;
      say(`Import error: ${err.message}`,true);
      fileTxt.textContent = err.message;
    }
  });

  sheetSel.addEventListener('change', async () => {
    const f = fileInp.files?.[0];
    if(!f || !inspected) return;

    let ticket = ++ticketNo;
    AddBtn.disabled = true;
    const sheetIdx = Number(sheetSel.value) || 0;
    fileTxt.textContent = `Reading worksheet ${sheetIdx + 1} …`;

    try {
      let info = await BIG.inspect(f, sheetIdx);
      if(ticket !== ticketNo) return;
      inspected = info;
      fillColumns();
    } catch (err) {
      if(ticket !== ticketNo) return;
      say(err.message, true);
      fileTxt.textContent = err.message;
    }
  });

  // fill the column dropdowns + guess lat/lon from the header names
  function fillColumns() {
    if(!inspected) return;

    const info = inspected;
    const headers = info.headers.map((v) => String(v ?? '').trim());
    const optional = [['', '— None —'],...headers.filter(Boolean).map((x) => [x, x])];
    let required = optional.filter((x) => x[0]);
    const guess = (re) => headers.find((h) => re.test(h)) || "";
    const mercator = crsSel.value === 'EPSG:3857';

    setOpts(latSel, required,guess(mercator ? /(^y$|northing|y_coord)/i : /(^lat$|latitude|lat_deg|y_deg)/i));
    setOpts(lonSel,required, guess(mercator ? /(^x$|easting|x_coord)/i : /(^lon$|longitude|long_deg|lng|x_deg)/i));
    setOpts(nameSel,optional, "");
    setOpts(grpSel, optional, guess(/(group|line.?id|polygon.?id|feature.?id)/i));
    setOpts(ordSel, optional, guess(/(order|vertex|sequence|seq|index)/i));

    let f = fileInp.files?.[0];
    fileTxt.textContent = `${info.sheets[info.sheetIndex].name}: ${headers.length} columns · ${(f.size / 1048576).toFixed(2)} MiB. All rows scanned when Create layer is pressed.`;
    AddBtn.disabled = false;
    progressTxt.textContent = '';
  }

  async function addTableLayer() {
    const f = pickFile();
    if(!f) return;
    if(GisImp.isGIS(f.name)) return addGisLayer();
    if(!inspected) return;
    if(layers.length >= C.MAX_LAYERS) return say("Maximum 30 imported layers.", true);

    const ticket = ++ticketNo;
    AddBtn.disabled = true;
    progressTxt.textContent = 'Reading data… 0%';

    try {
      let config = {
        lat: latSel.value,
        lon: lonSel.value,
        name: nameSel.value,
        group: grpSel.value,
        order: ordSel.value,
        geometry: geomSel.value,
        sourceCrs: crsSel.value,
        displayMode: displaySel.value
      };
      const result = await BIG.buildLayer(f, inspected, config, (pct) => {
        if (ticket === ticketNo) progressTxt.textContent = `Scanning ${f.name} … ${pct}%`;
      });
      if(ticket !== ticketNo) return;

      const features = result.features;
      if(!features.length) throw Error('No valid geometry found.');

      const { stats } = result;
      const baseName = layerNameInp.value.trim() || currentFile;
      let layerName = baseName;
      if(result.aggregated) layerName = `${baseName.slice(0, 49)} [DENSITY ${stats.gridDegrees}°]`;
      else if (result.partial) layerName = `${baseName.slice(0, 48)} [SAMPLE ${features.length}/${stats.valid}]`;

      const layer = C.layerSafe({
        id: newId(),
        name: layerName,
        visible: true,
        cluster: features.length > 150,
        source: {
          filename: f.name,
          importedAt: new Date().toISOString(),
          originalCrs: crsSel.value,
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
          labelColumn: result.aggregated ? '' : nameSel.value,
          showLabels: !result.aggregated && !!nameSel.value && features.length <= 1500,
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
      progressTxt.textContent = progress;

      if (result.aggregated) {
        say(`Density grid created: ${stats.valid.toLocaleString()} points counted in ${features.length} cells. Export contains aggregate cells only.`);
      } else if(result.partial){
        say(`${summary} Representative sample only; exported layer does NOT include all input points.`);
      } else {
        say(summary);
      }
    } catch(err) {
      if(ticket !== ticketNo) return;
      say(`Layer import failed: ${err.message}`, true);
      progressTxt.textContent = err.message;
    } finally {
      if(ticket === ticketNo) AddBtn.disabled = false;
    }
  }

  async function addGisLayer() {
    const files = Array.from(fileInp.files || []);
    if(!files.length) return;
    if(layers.length >= C.MAX_LAYERS) return say("Maximum 30 imported layers.", true);

    const ticket = ++ticketNo;
    AddBtn.disabled = true;
    progressTxt.textContent = 'Importing geographic features…';

    try {
      let result = await GisImp.parse(files);
      if(ticket !== ticketNo) return;

      const count = result.features.length;
      const layer = C.layerSafe({
        id: newId(),
        name: layerNameInp.value.trim() || currentFile,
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
          labelColumn: "name",
          showLabels: count <= 1500,
          labelSize: 11
        },
        features: result.features
      });

      layers.push(layer);
      syncLayers();
      persist();
      renderLayers();

      let total = count.toLocaleString();
      const { counts, warnings } = result;
      const warningText = warnings.length
        ? `${warnings.length} warning(s): ${warnings.slice(0, 3).join(" | ")}`
        : 'All features retained.';
      progressTxt.textContent = `Imported ${total} features (${counts.points} points, ${counts.lines} lines, ${counts.polygons} polygons). ${warningText}`;
      say(`Imported ${total} GIS features. ${warnings.length ? 'Review import warnings below.' : 'No sampling.'}`);
    } catch(err) {
      if(ticket !== ticketNo) return;
      say(`GIS import failed: ${err.message}`, true);
      progressTxt.textContent = String(err.message || err);
    } finally {
      if(ticket === ticketNo) AddBtn.disabled = false;
    }
  }

  // coverage links
  el('h3', "Saudi 4G / 5G coverage reference", "",LayersTab);
  el('p', 'Verified coverage polygons are NOT bundled. Compare coverage at a location using external sources, or import a licensed WGS 84 coverage KML/KMZ/Shapefile here. Do not treat crowd-sourced test points or station distance as verified coverage.', 'notice', LayersTab);

  const covLinks = el('div', null, 'grid', LayersTab);
  const COVERAGE = [
    ["CST official coverage maps", 'https://www.cst.gov.sa/en/services/Coverage-Maps'],
    ['nPerf coverage by operator', 'https://www.nperf.com/en/map/SA/-/-/signal'],
    ["Mobily coverage checker", 'https://mobgis.mobily.com.sa/EportalClients/CoverageCheck/HomePageEN.html?lang=en'],
    ["Zain coverage map", 'https://sa.zain.com/en/5g-coverage?AF_language=en']
  ];
  for (const [title, url] of COVERAGE){
    const link = el('a', title, 'small', covLinks);
    link.href = url;
    link.target = '_blank';
    link.rel = "noopener noreferrer";
    link.style = "color:#086c63;text-decoration:underline;padding:4px";
  }
  button(covLinks, "Download field-coverage CSV template", () => {
    download('gnss-cors-4g-5g-observations-template.csv',
      'operator,technology,latitude,longitude,observed_utc,signal_dbm,measurement_source,notes\n',
      'text/csv;charset=utf-8');
  });

  // ===== LAYERS: manager =====
  el('hr', null, 'section-sep', LayersTab);
  el("h3", 'Layer manager', '', LayersTab);
  const layerCount = el("p", 'No imported layers.', "count", LayersTab);
  const layerList = el('div', null,"", LayersTab);

  function syncLayers() {
    updateLegend();
    if(!initialized) return;
    send("layers", { layers });
    send('setDrawingsVisible', { visible: drawingVisible });
    send('drawingsStyle', { style: drawingStyle });
  }

  // re-check layer after a change then send to map
  function layerChanged(layer){
    try {
      Object.assign(layer, C.layerSafe(layer));
      syncLayers();
      persist();
    } catch(e) {
      say(e.message, true);
    }
  }

  const matchTerm = (f,term) =>
    !term || Object.values(f.properties || {}).some((v) => String(v ?? '').toLowerCase().includes(term));

  function exportLayer(layer, format){
    try {
      const suffix = layer.source.sampled ? '_SAMPLED' : layer.source.aggregated ? "_AGGREGATED" : '';
      let name = `${String(layer.name).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 45)}${suffix}_${stamp()}`;

      switch (format){
        case "csv": download(`${name}.csv`, GisExp.csv([layer]), 'text/csv;charset=utf-8'); break;
        case "geojson": download(`${name}.geojson`, GisExp.geoJSON([layer]),'application/geo+json'); break;
        case 'kml': download(`${name}.kml`, GisExp.kml([layer]), 'application/vnd.google-earth.kml+xml'); break;
        case 'kmz': download(`${name}.kmz`,GisExp.kmz([layer])); break;
        case 'shp': download(`${name}.zip`,GisExp.shapefile([layer])); break;
        default: throw Error('Unknown export format.');
      }

      if(layer.source.sampled){
        say(`Exported MAPPED SAMPLE only (${layer.features.length} of ${layer.source.totalValid} valid rows). Full original file is not in workspace.`);
      } else if(layer.source.aggregated) {
        say(`Exported ${layer.features.length} DENSITY CELLS summarizing ${layer.source.totalValid.toLocaleString()} input points; original rows are not in this export.`);
      }
    } catch(err) {
      say(`Layer export error: ${err.message}`, true);
    }
  }

  function field(parent, title, control){
    const cell = el('div', null, '', parent);
    label(cell, title);
    cell.append(control);
    return cell;
  }

  // one card in layer manager (drawings get a smaller one)
  function LayerCard(layer, isDrawings = false) {
    let card = el('div', null, 'layer', layerList);
    let head = el("div", null, 'layer-head', card);
    const visibleBox = input(head, "checkbox");
    visibleBox.checked = isDrawings ? drawingVisible : layer.visible;
    visibleBox.setAttribute('aria-label', `Show ${layer.name}`);
    let swatch = el("span", null, 'layer-swatch', head);
    swatch.style.background = layer.style.color;
    el('strong', layer.name, '', head);

    const sub = el('div', isDrawings ? `${drawings.length} saved drawing(s)` : `${layer.features.length} mapped feature(s)`, "layer-sub", card);

    if (!isDrawings && layer.source.aggregated) {
      el('span', `AGGREGATED · ${layer.source.totalValid.toLocaleString()} points → ${layer.features.length} cells (${layer.source.gridDegrees}° grid)`, 'layer-badge', card);
      el('div', 'Exports contain density centroids and counts, NOT the original point records.', 'layer-sub', card);
    }
    if (!isDrawings && layer.source.sampled) {
      el("span", `SAMPLED · ${layer.features.length} of ${layer.source.totalValid.toLocaleString()} valid points`, 'layer-badge',card);
      el('div', "Exports contain only mapped features, not all rows from the original source file.", 'layer-sub', card);
    }

    visibleBox.addEventListener("change", () => {
      if(isDrawings) {
        drawingVisible = visibleBox.checked;
        send("setDrawingsVisible", { visible: drawingVisible });
        persist();
        updateLegend();
      } else {
        layer.visible = visibleBox.checked;
        layerChanged(layer);
      }
    });

    const styleChanged = () => {
      if(isDrawings) {
        send('drawingsStyle', { style: drawingStyle });
        persist();
        updateLegend();
      } else {
        layerChanged(layer);
      }
    };

    const controls = el('div', null, "layer-controls", card);

    let colorInput = input(null, 'color');
    colorInput.value = layer.style.color;
    field(controls, "Color", colorInput);

    const opacityInput = input(null, "range");
    opacityInput.min = '0.1';
    opacityInput.max = "1";
    opacityInput.step = "0.1";
    opacityInput.value = String(layer.style.opacity);
    field(controls, "Opacity", opacityInput);

    const widthSelect = select(null, Array.from({ length: 8 }, (_,i) => [i + 1, `${i + 1}px`]), String(layer.style.width));
    field(controls, 'Line width', widthSelect);

    colorInput.addEventListener("change", () => {
      layer.style.color = colorInput.value;
      swatch.style.background = colorInput.value;
      styleChanged();
    });
    opacityInput.addEventListener('change', () => {
      layer.style.opacity = Number(opacityInput.value);
      styleChanged();
    });
    widthSelect.addEventListener('change',() => {
      layer.style.width = Number(widthSelect.value);
      styleChanged();
    });

    if(isDrawings) return;

    const clusterRow = el("div", null, "row", card);
    const clusterBox = input(clusterRow,"checkbox");
    clusterBox.checked = layer.cluster === true;
    el('span', 'Cluster point markers at low zoom (original data preserved)', 'small',clusterRow);
    clusterBox.addEventListener('change', () => {
      layer.cluster = clusterBox.checked;
      layerChanged(layer);
    });

    const shapeSelect = select(null, C.MARKER_SHAPES.map((x) => [x, x[0].toUpperCase() + x.slice(1)]), layer.style.marker);
    field(controls, 'Marker shape', shapeSelect);
    shapeSelect.addEventListener('change', () => {
      layer.style.marker = shapeSelect.value;
      layerChanged(layer);
    });

    const sizeSelect = select(null, [6, 8, 9, 11, 13, 16, 19].map((x) => [x, `${x}px`]), String(layer.style.markerSize));
    field(controls, 'Marker size', sizeSelect);
    sizeSelect.addEventListener('change', () => {
      layer.style.markerSize = Number(sizeSelect.value);
      layerChanged(layer);
    });

    const columns = [...new Set(layer.features.flatMap((f) => Object.keys(f.properties || {})))].slice(0, 35);

    const labelSelect = select(null, [['', 'None — no labels'], ...columns.map((x) => [x, x])], layer.style.labelColumn || "");
    field(controls, 'Label column', labelSelect);
    labelSelect.addEventListener("change", () => {
      layer.style.labelColumn = labelSelect.value;
      layer.style.showLabels = !!labelSelect.value;
      layerChanged(layer);
      renderLayers();
    });

    const labelToggle = input(null, "checkbox");
    labelToggle.checked = layer.style.showLabels === true;
    labelToggle.disabled = !layer.style.labelColumn;
    const labelCell = el('div', null, "", controls);
    label(labelCell, 'Show labels');
    labelCell.append(labelToggle);
    labelToggle.addEventListener('change', () => {
      layer.style.showLabels = labelToggle.checked;
      layerChanged(layer);
    });

    const labelSizeSelect = select(null, [9, 10, 11,12, 13, 14, 16, 18].map((x) => [x, `${x}px`]), String(layer.style.labelSize));
    field(controls, "Label text size", labelSizeSelect);
    labelSizeSelect.addEventListener("change", () => {
      layer.style.labelSize = Number(labelSizeSelect.value);
      layerChanged(layer);
    });

    const statusSelect = select(null, [["", "Uniform marker color"], ...columns.map((x) => [x, x])], layer.style.statusColumn || '');
    field(controls,'Color by health/status code', statusSelect);
    statusSelect.addEventListener('change', () => {
      layer.style.statusColumn = statusSelect.value;
      layerChanged(layer);
    });
    if(layer.style.statusColumn) {
      el("div", 'Status colors: 1 Active = green · 2 Communication / Latency = amber · 3 No data = red · 0 = gray.', 'layer-sub', card);
    }

    const filterInput = input(card, "search", layer.filter || '');
    filterInput.placeholder = 'Filter mapped features by any attribute…';
    filterInput.setAttribute('aria-label', `Search features in ${layer.name}`);
    let filterTimer;
    filterInput.addEventListener("input", () => {
      clearTimeout(filterTimer);
      layer.filter = filterInput.value.slice(0, 90);
      let term = layer.filter.toLowerCase();
      const shown = layer.features.filter((f) => matchTerm(f, term));
      sub.textContent = `${shown.length} of ${layer.features.length} mapped features visible${layer.source.sampled ? " · sampled layer" : ''}`;
      filterTimer = setTimeout(() => layerChanged(layer), 220);
    });

    const actions = el("div", null,'layer-action-row',card);
    button(actions, 'Attribute table',() => {
      attrLayerID = layer.id;
      renderTable();
      attrPanel.scrollIntoView({ block: "nearest", behavior: 'smooth' });
    });
    button(actions, 'Fit to layer', () => send("fitLayer", { id: layer.id }));
    button(actions, 'Remove', () => {
      layers = layers.filter((x) => x.id !== layer.id);
      syncLayers();
      persist();
      renderLayers();
    });

    const exportRow = el("div", null, 'layer-action-row',card);
    const formatSelect = select(exportRow,[
      ["csv",'CSV (attributes)'],
      ['geojson', 'GeoJSON'],
      ['kml', 'KML'],
      ["kmz",'KMZ'],
      ["shp",'Shapefile ZIP']
    ], 'geojson');
    formatSelect.style.flex = '2';
    button(exportRow, 'Export this layer', () => exportLayer(layer,formatSelect.value));

    const inspectBox = el('details', null, '', card);
    el('summary', "Inspect coordinates and attributes", "", inspectBox);
    const featureOptions = layer.features.slice(0, 1500).map((f, i) => {
      let caption = String(f.properties?.[layer.style.labelColumn] ?? f.properties?.station_code ?? f.geometry.type).slice(0,40);
      return [i, `${i + 1} · ${caption}`];
    });
    const featureSelect = select(inspectBox, featureOptions, '0');
    const featureJson = el('pre', '', '', inspectBox);
    const showFeature = () => {
      const f = layer.features[Number(featureSelect.value)];
      featureJson.textContent = f ? JSON.stringify({ geometry: f.geometry, properties: f.properties },null, 2) : "No feature";
    };
    featureSelect.addEventListener('change', showFeature);
    if (layer.features.length) showFeature();
  }

  function renderLayers() {
    updateLegend();
    layerList.replaceChildren();
    renderTable();
    layerCount.textContent = `${layers.length} imported layer(s) · ${drawings.length} drawings`;

    LayerCard({ name: "Drawings", style: drawingStyle }, true);
    for (let layer of layers) LayerCard(layer);
  }

  // ===== LAYERS: attribute table + selection =====
  // (paging is only so the DOM isnt huge, exports still get everything)
  el('hr', null,'section-sep', LayersTab);
  el("h3", "Attribute table and spatial selection", '', LayersTab);
  const attrPanel = el('div',null, '', LayersTab);

  const attrLayerSel = select(attrPanel);
  attrLayerSel.setAttribute('aria-label', "Choose layer for table");
  let attrSearch = input(attrPanel, 'search');
  attrSearch.placeholder = "Search all attributes in selected layer";
  const attrSummary = el('p', 'Select a layer above.', "small", attrPanel);
  const tableHolder = el('div', null, 'attrib-scroll', attrPanel);
  let tableActions = el('div', null, "grid", attrPanel);

  const boundarySel = select(attrPanel);
  boundarySel.setAttribute('aria-label', 'Drawing to use for spatial selection');
  let radiusRow = el('div', null, "row", attrPanel);
  let radiusInp = input(radiusRow, 'number', '500');
  radiusInp.min = '1';
  radiusInp.max = '100000';
  radiusInp.title = 'Radius in metres';
  const selMsg = el('p', 'Spatial analyses are approximate and use imported features (not visual clusters).', 'small', attrPanel);

  const attrLyr = () => layers.find((l) => l.id === attrLayerID);
  const pickedIdx = () => selRows.get(attrLayerID) || new Set();

  function setSelection(indices) {
    const layer = attrLyr();
    if (!layer) return;
    const valid = new Set(indices.filter((i) => Number.isSafeInteger(i) && i >= 0 && i < layer.features.length));
    selRows.set(layer.id, valid);
    send("selection",{ id: layer.id,indices: [...valid] });
    renderTable();
  }

  function matchingRows() {
    const layer = attrLyr();
    if(!layer) return [];
    const term = attrQuery.toLowerCase();
    return layer.features.map((f, i) => ({ f, i })).filter(({ f }) => matchTerm(f, term));
  }

  function renderTable(){
    if(!layers.some((l) => l.id === attrLayerID)) attrLayerID = layers[0]?.id || '';
    setOpts(attrLayerSel, layers.map((l) => [l.id,l.name]), attrLayerID);
    setOpts(boundarySel,
      [['', "Choose a saved boundary or point…"], ...drawings.map((d) => [d.id, `${d.label} (${d.geometry.type})`])],
      boundarySel.value || "");

    tableHolder.replaceChildren();
    const layer = attrLyr();
    if(!layer){
      attrSummary.textContent = "Import a layer to browse its attributes.";
      return;
    }

    const rows = matchingRows();
    const picked = pickedIdx();
    const pageCount = Math.max(1, Math.ceil(rows.length / PAGE));
    attrPage = Math.min(attrPage, pageCount - 1);

    attrSummary.textContent =
      `${layer.features.length.toLocaleString()} total · ${rows.length.toLocaleString()} matching · ` +
      `${picked.size.toLocaleString()} selected · page ${attrPage + 1}/${pageCount}. ` +
      `CRS: ${layer.source?.originalCrs || 'EPSG:4326 (inferred / input validated)'}`;

    const keys = [...new Set(layer.features.slice(0, 200).flatMap((f) => Object.keys(f.properties || {})))].slice(0, 7);
    const table = el('table', null,'', tableHolder);
    const head = el("tr", null, '', table);
    for (let h of ['Pick', '#', 'Geom', ...keys]) el('th', h,"", head);

    for(let { f, i } of rows.slice(attrPage * PAGE, (attrPage + 1) * PAGE)){
      const tr = el("tr", null, '', table);
      const pickCell = el('td', null, '', tr);
      const pick = input(pickCell, 'checkbox');
      pick.checked = picked.has(i);
      pick.addEventListener("change", () => {
        const next = new Set(pickedIdx());
        if (pick.checked) next.add(i);
        else next.delete(i);
        setSelection([...next]);
      });
      el('td', String(i + 1), '', tr);
      el("td", f.geometry.type, '', tr);
      for (const key of keys) el('td',String(f.properties?.[key] ?? '').slice(0, 140), '', tr);
    }
  }

  attrLayerSel.addEventListener('change', () => {
    attrLayerID = attrLayerSel.value;
    attrPage = 0;
    renderTable();
  });
  attrSearch.addEventListener('input', () => {
    attrQuery = attrSearch.value.slice(0, 120);
    attrPage = 0;
    renderTable();
  });

  button(tableActions, "Previous page", () => {
    attrPage = Math.max(0, attrPage - 1);
    renderTable();
  });
  button(tableActions,'Next page', () => {
    let lastPage = Math.ceil(matchingRows().length / PAGE) - 1;
    attrPage = Math.min(Math.max(0, lastPage), attrPage + 1);
    renderTable();
  });
  button(tableActions, 'Select all matching', () => setSelection(matchingRows().map((x) => x.i)));
  button(tableActions, 'Clear selection', () => setSelection([]));

  function pickedFeatures(layer) {
    return [...pickedIdx()].sort((a, b) => a - b).map((i) => layer.features[i]);
  }

  button(tableActions, 'Export selected GeoJSON', () => {
    const layer = attrLyr();
    if(!layer) return;
    const features = pickedFeatures(layer);
    if(!features.length) return say("Select features first.",true);
    download(`selected_${stamp()}.geojson`, GisExp.geoJSON([{ ...layer, features }]),"application/geo+json");
  });
  button(tableActions, 'Export selected CSV', () => {
    const layer = attrLyr();
    if(!layer) return;
    const features = pickedFeatures(layer);
    if (!features.length) return say("Select features first.", true);
    download(`selected_${stamp()}.csv`, GisExp.csv([{ ...layer, features }]),'text/csv;charset=utf-8');
  });

  const boundaryOf = () => drawings.find((x) => String(x.id) === boundarySel.value);
  const analysisBtns = el("div", null, 'grid', attrPanel);

  button(analysisBtns, 'Select within polygon', () => {
    const d = boundaryOf();
    const layer = attrLyr();
    if (!layer || d?.geometry?.type !== "Polygon") return say('Choose a polygon drawing and a target layer.', true);
    try {
      const hits = SP.selectWithin(layer.features, d.geometry);
      setSelection(hits);
      selMsg.textContent = `${hits.length} features intersect or lie within ${d.label}. Approximate geographic analysis.`;
    } catch(e) {
      say(e.message, true);
    }
  });

  button(analysisBtns, 'Select near point', () => {
    const d = boundaryOf();
    const layer = attrLyr();
    if(!layer || d?.geometry?.type !== 'Point') return say('Choose a point drawing and a target layer.', true);
    const radius = Number(radiusInp.value);
    if (!Number.isFinite(radius) || radius < 1 || radius > 100000) return say('Radius must be between 1 and 100,000 m.', true);
    try {
      const hits = SP.selectNear(layer.features, d.geometry.coordinates, radius);
      setSelection(hits);
      selMsg.textContent = `${hits.length} features within approximately ${radius.toLocaleString()} m of ${d.label}.`;
    } catch(e) {
      say(e.message, true);
    }
  });

  button(analysisBtns, 'Layer QC report',() => {
    let layer = attrLyr();
    if(!layer) return;
    const q = SP.qc(layer.features);
    const pairs = q.duplicateCoordinates.map((a) => "Rows " + a.join('/')).join('; ');
    selMsg.textContent =
      `QC for ${layer.name}: ${q.points}/${q.total} points, ${q.duplicateCoordinates.length} duplicate coordinate pairs (showing max 20), ` +
      `${q.duplicateIDs.length} duplicate IDs (max 20). ${pairs}`;
  });

  el("p", "National reference frames (e.g. GRF17) and projected UTM require validated transformations before import; the tool does not relabel those coordinates as WGS 84. Point buffers and geometry tests are approximate. Exported selections contain original geometries, never visual clusters.", 'notice', attrPanel);

  // ===== EXPORT =====
  let ExportTab = sections.Export;
  el('h3', 'Export station data and GIS layers', "", ExportTab);
  const expBtns = el("div",null,'grid', ExportTab);

  function download(filename,content, mime = 'text/plain;charset=utf-8') {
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

  function needStations(fn){
    if (!stations.length) return say('No station data available yet.', true);
    fn();
  }

  button(expBtns, "Stations CSV", () => needStations(() =>
    download(`gnss-cors-stations-${stamp()}.csv`,C.stationCSV(stations,capturedAt), 'text/csv;charset=utf-8')));
  button(expBtns, 'Stations GeoJSON', () => needStations(() =>
    download(`gnss-cors-stations-${stamp()}.geojson`, JSON.stringify(C.stationGeoJSON(stations,capturedAt)), 'application/geo+json')));
  button(expBtns, 'Health Excel', () => needStations(() =>
    download(`gnss-cors-health-${stamp()}.xlsx`, XL.writeXlsx(C.healthReportSheets(stations, capturedAt)))));

  // layers + drawings as one more layer
  function allLyrs() {
    const drawingFeatures = drawings.map((d) => ({
      type: "Feature",
      geometry: d.geometry,
      properties: { name: d.label, purpose: d.purpose }
    }));
    return [...layers, { id: DRAW_ID, name: 'Drawings', visible: true,style: drawingStyle, features: drawingFeatures }];
  }

  button(expBtns, 'Layers GeoJSON', () =>
    download(`gnss-cors-layers-${stamp()}.geojson`, GisExp.geoJSON(allLyrs()), 'application/geo+json'));
  button(expBtns, "Layers CSV", () =>
    download(`gnss-cors-layers-${stamp()}.csv`, GisExp.csv(allLyrs()), 'text/csv;charset=utf-8'));
  button(expBtns, "Layers KML", () =>
    download(`gnss-cors-layers-${stamp()}.kml`, GisExp.kml(allLyrs()),'application/vnd.google-earth.kml+xml'));
  button(expBtns, 'Layers KMZ', () =>
    download(`gnss-cors-layers-${stamp()}.kmz`,GisExp.kmz(allLyrs())));
  button(expBtns, 'Layers Shapefile ZIP', () =>
    download(`gnss-cors-layers-${stamp()}.zip`,GisExp.shapefile(allLyrs())));

  el('h3', 'Printable map report', '', ExportTab);
  el('p', 'Creates a standalone HTML map report with a legend, north arrow and approximate scale bar. Open the downloaded HTML in Chrome and choose Print → Save as PDF. Basemap tiles are not copied.', 'small', ExportTab);
  button(ExportTab, 'Download printable map report', () => {
    try {
      const items = [...layers];
      if (drawingVisible && drawings.length) {
        items.push({
          id: DRAW_ID,
          name: "Drawings",
          visible: true,
          style: drawingStyle,
          features: drawings.map((d) => ({ geometry: d.geometry, properties: { name: d.label } }))
        });
      }
      download(`GNSS-CORS-map-report-${stamp()}.html`, SP.printableHTML(items, drawings),'text/html;charset=utf-8');
    } catch(e) {
      say(`Map report: ${e.message}`, true);
    }
  });

  el('h3', 'Project workspace', '', ExportTab);
  el('p', 'Layers, drawing geometries and styles are automatically saved locally in Chrome. Station health values are not persisted; refresh SensorMap for updated status.', "small", ExportTab);
  let workspaceRow = el('div', null, 'row',ExportTab);
  button(workspaceRow, 'Save workspace JSON',() =>
    download(`gnss-cors-workspace-${stamp()}.json`, JSON.stringify(workspaceData(), null, 2), "application/json"));

  const restoreInp = input(ExportTab, 'file');
  restoreInp.accept = ".json";
  restoreInp.setAttribute("aria-label", "Restore previously exported workspace JSON");
  restoreInp.addEventListener('change', async () => {
    try {
      const f = restoreInp.files?.[0];
      if(!f) return;
      if (f.size > 2200000) throw new Error("Workspace exceeds 2 MB limit.");
      const checked = C.workspaceSafe(JSON.parse(await f.text()));
      await restoreWorkspace(checked);
      say('Workspace restored. Imported layers and drawings returned to SensorMap.');
    } catch(err){
      say(`Restore failed: ${err.message}`, true);
    }
  });

  const cleanRow = el('div',null, 'row', ExportTab);
  button(cleanRow, 'Clear drawings',() => {
    if (drawings.length && confirm(`Delete all ${drawings.length} saved drawings?`)){
      send('clear');
      say('Drawings cleared. Imported layers were kept.');
    }
  });
  button(cleanRow, "Clear imported layers", () => {
    layers = [];
    syncLayers();
    persist();
    renderLayers();
    say('Imported layers cleared.');
  });

  const footer = el("footer", null, '', body);
  el('div', 'Distances/areas use a spherical approximation (not survey-grade). Coordinates assumed WGS84 (EPSG:4326) for export; verify original datum, epoch and height. Sample/density exports represent mapped points or aggregates, never all original records. Data stays on your device.',"", footer);
  el('div', 'Independent tool, not endorsed by GEOSA.', '', footer);

  // ===== saving / loading the workspace =====
  function workspaceData() {
    const drawingsLayer = {
      id: DRAW_ID,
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

  function unpack(workspace){
    const drawingsLayer = workspace.layers.find((l) => l.id === DRAW_ID);
    layers = workspace.layers.filter((l) => l.id !== DRAW_ID);

    drawings = (drawingsLayer?.features || []).map((f, i) => {
      const savedId = f.properties.toolkit_id;
      return {
        id: Number.isSafeInteger(savedId) && savedId > 0 ? savedId : i + 1,
        label: String(f.properties.name || `Drawing ${i + 1}`).slice(0, 80),
        purpose: f.properties.purpose === "nearest" ? 'nearest' : "drawing",
        geometry: f.geometry
      };
    });
    // hand edited files can have duplicate ids -> renumber
    if (new Set(drawings.map((d) => d.id)).size !== drawings.length){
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
        let data = workspaceData();
        if (JSON.stringify(data).length > 7500000){
          throw new Error('Local workspace exceeds 7.5 MB; export your workspace before leaving this page.');
        }
        await chrome.storage.local.set({ [STORE_KEY]: data });
      } catch (e) {
        say(`Workspace not saved: ${e.message}`, true);
      }
    }, 250);
  }

  async function restoreWorkspace(workspace){
    unpack(workspace);
    refreshDrawings();
    renderLayers();
    send("restoreDrawings", { drawings });
    syncLayers();
    persist();
  }

  async function loadSaved() {
    try {
      const saved = await chrome.storage.local.get(STORE_KEY);
      if(saved[STORE_KEY]) unpack(C.workspaceSafe(saved[STORE_KEY]));
    } catch(e) {
      say(`Workspace load warning: ${e.message}`, true);
    }
    initialized = true;
    refreshDrawings();
    renderLayers();
    send('restoreDrawings', { drawings });
    syncLayers();
    send('snapshot');
  }

  // ===== messages from bridge.js =====
  function gotSnapshot(msg){
    if(!['EPSG:3857', "EPSG:900913", "EPSG:4326"].includes(msg.projection)) throw new Error('Unsupported projection.');

    const next = C.stations(msg.stations);
    connected = true;
    Object.values(modeBtns).forEach((b) => { b.disabled = false; });

    const validTime = typeof msg.capturedAt === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(msg.capturedAt);
    capturedAt = validTime ? msg.capturedAt : new Date().toISOString();

    let signature = JSON.stringify(next);
    stations = next;

    // only rebuild lists if something changed
    if(signature !== lastSig) {
      lastSig = signature;
      filterStations();

      const previousB = pairSel.value;
      setOpts(pairSel, stations.map((s) => [s.code,s.code]), previousB);
      if (!pairSel.value && stations.length > 1) pairSel.selectedIndex = 1;
      renderHealth();

      if (selDrawing !== null) {
        const d = drawings.find((x) => x.id === selDrawing);
        if(d?.purpose === 'nearest') showDrawing(d);
      }
    }

    updateLegend();
    stationCount.textContent = `${stations.length} stations · captured ${new Date(capturedAt).toLocaleTimeString()}`;
    say(stations.length ? `Connected: ${stations.length} CORS stations. Workspace ready.` : "Map connected; awaiting stations.");
  }

  function gotDrawing(msg) {
    if(!Number.isSafeInteger(msg.id) || msg.id <= 0 || drawings.some((d) => d.id === msg.id) || drawings.length >= 200) {
      throw new Error('Invalid drawing identifier or limit reached.');
    }
    drawings.push({
      id: msg.id,
      label: String(msg.label || `Drawing ${msg.id}`).slice(0, 80),
      purpose: msg.purpose === 'nearest' ? 'nearest' : 'drawing',
      geometry: C.geometry(msg.geometry)
    });
    refreshDrawings();
    persist();
    showTab("Draw");
    say('Drawing added and saved locally.');
  }

  let recent = [];

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== ORIGIN) return;

    const msg = event.data;
    if (!msg || msg.channel !== CHANNEL || msg.direction !== 'to-ui' || typeof msg.type !== 'string') return;

    // rate limit 50/sec
    const now = Date.now();
    recent = recent.filter((t) => now - t < 1000);
    if (recent.length >= 50) return;
    recent.push(now);

    try {
      switch(msg.type) {
        case "snapshot":
          gotSnapshot(msg);
          break;

        case "mapZoom":
          if (Number.isFinite(msg.zoom)){
            mapZoom = msg.zoom;
            updateLegend();
          }
          break;

        case "mode":
          if(['browse', "line", 'polygon', 'point', 'nearest'].includes(msg.mode)){
            mode = msg.mode;
            for (const [key, b] of Object.entries(modeBtns)) b.classList.toggle('active', mode === key);
            FinishBtn.disabled = !["line", 'polygon'].includes(mode);
          }
          break;

        case "drawing":
          gotDrawing(msg);
          break;

        case 'removed':
          drawings = drawings.filter((d) => d.id !== msg.id);
          refreshDrawings();
          persist();
          break;

        case "cleared":
          drawings = [];
          refreshDrawings();
          persist();
          break;

        case 'error':
          say(typeof msg.message === 'string' ? msg.message : 'Map operation failed.', true);
          break;
      }
    } catch(e) {
      // tell the map to drop it too so both sides match
      if (msg.type === 'drawing' && Number.isSafeInteger(msg.id)) send('reject', { id: msg.id });
      say(e.message,true);
    }
  });

  document.addEventListener('keydown', (e) => {
    if(e.isTrusted && e.key === 'Escape' && mode !== "browse") {
      send("mode", { mode: 'browse' });
      say('Sketch cancelled.');
    }
  });

  loadSaved();

  // keep asking for stations till the map answers (gives up after ~6 min)
  let attempts = 0;
  const poll = setInterval(() => {
    if (connected && stations.length){
      clearInterval(poll);
      return;
    }
    if (++attempts > 180) {
      clearInterval(poll);
      if(!connected) say('Map connection unavailable. Click the Chrome extension icon to retry.', true);
      return;
    }
    send("snapshot");
  },2000);
})();
