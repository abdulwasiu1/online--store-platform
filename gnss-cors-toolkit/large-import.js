// Streaming import for big CSV / delimited TXT / XLSX files (up to 64 MiB).
// Memory stays bounded: files are read as streams and big point sets are
// sampled down to the 10,000 feature limit. Lines and polygons are never sampled.
// Only File/Blob streams and DecompressionStream are used - no network.
(() => {
  'use strict';

  const Core = globalThis.GnssCorsCore || (typeof require === 'function' ? require('./core.js') : null);

  const MAX_FILE_BYTES = 64 * 1024 * 1024; // leaves room for the 50 MB files people actually have
  const MAX_ROWS = 5_000_000;
  const MAX_COLUMNS = 128;
  const MAX_CELL_CHARS = 12_000;
  const SAMPLE_LIMIT = Core?.MAX_LAYER_FEATURES || 10000;
  const MAX_GEOMETRY_ROWS = 25_000;

  const MAX_XLSX_ENTRIES = 5000;
  const MAX_SHEET_XML_BYTES = 512 * 1024 * 1024;
  const MAX_SHARED_XML_BYTES = 160 * 1024 * 1024;
  const MAX_SHARED_STRINGS = 600_000;
  const MAX_SHARED_STRING_CHARS = 96 * 1024 * 1024;

  const decoder = new TextDecoder('utf-8');

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }

  // incremental CRC so we can check entries while streaming them
  function updateCRC(crc, chunk) {
    for (let i = 0; i < chunk.length; i++) crc = crcTable[(crc ^ chunk[i]) & 255] ^ (crc >>> 8);
    return crc >>> 0;
  }

  function checkCRC(crc, entry) {
    if (((crc ^ 0xffffffff) >>> 0) !== entry.crc) throw Error('XLSX ZIP entry checksum mismatch.');
  }

  const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

  // the parsed XLSX directory is cached per File so changing sheets is cheap
  const xlsxCache = new WeakMap();

  function checkFile(file) {
    if (!file || typeof file.size !== 'number' || typeof file.slice !== 'function' || typeof file.stream !== 'function') {
      throw Error('Choose a local file.');
    }
    if (file.size > MAX_FILE_BYTES) throw Error('File is larger than 64 MiB. Split it into files of 64 MiB or less.');
    if (!file.size) throw Error('The file is empty.');

    const name = String(file.name || '');
    if (!/\.(csv|txt|xlsx)$/i.test(name)) throw Error('Choose a .csv, .txt or .xlsx file.');
    return /\.xlsx$/i.test(name) ? 'xlsx' : 'text';
  }

  const NAMED_ENTITIES = { '&lt;': '<', '&gt;': '>', '&amp;': '&', '&quot;': '"', '&apos;': "'" };

  function xmlDecode(s) {
    return String(s).replace(/&#(x[0-9a-f]+|\d+);|&(?:lt|gt|amp|quot|apos);/gi, (token, num) => {
      if (num) {
        const code = num[0].toLowerCase() === 'x' ? parseInt(num.slice(1), 16) : parseInt(num, 10);
        const ok = code >= 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
        return ok ? String.fromCodePoint(code) : '�';
      }
      return NAMED_ENTITIES[token.toLowerCase()] || token;
    });
  }

  // read an attribute out of a raw tag string, e.g. attr('r="A1" t="s"', 't')
  function attr(tagText, name) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = new RegExp('(?:^|\\s)' + escaped + '\\s*=\\s*(["\\\'])(.*?)\\1', 'i').exec(tagText);
    return m ? xmlDecode(m[2]) : '';
  }

  function sniffDelimiter(text) {
    const firstLine = String(text).replace(/^﻿/, '').split(/\r?\n/, 1)[0];
    const ranked = [',', '\t', ';', '|']
      .map((d) => ({ d, n: firstLine.split(d).length }))
      .sort((a, b) => b.n - a.n);

    if (ranked[0].n > 1) return ranked[0].d;
    if (/^\s*\S+(?:\s{1,})\S+/.test(firstLine)) return 'whitespace';
    return ',';
  }

  function detectEncoding(bytes) {
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
    return 'utf-8';
  }

  async function sniffText(file) {
    const head = new Uint8Array(await file.slice(0, 65536).arrayBuffer());
    return sniffDelimiter(new TextDecoder(detectEncoding(head)).decode(head));
  }

  // Reservoir sampling with a fixed seed, so the same file always gives the same sample.
  function createSampler(limit = SAMPLE_LIMIT) {
    let seed = 0x5f3759df;
    let count = 0;
    const sample = [];

    function take(row) {
      count++;
      if (sample.length < limit) {
        sample.push(row);
        return;
      }
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const slot = Math.floor((seed / 4294967296) * count);
      if (slot < limit) sample[slot] = row;
    }

    return {
      take,
      rows: () => sample.sort((a, b) => a.rowIndex - b.rowIndex),
      get total() { return count; }
    };
  }

  // Streams a delimited text file and calls onRow(cells, rowNumber) for every non-blank row.
  async function eachDelimitedRow(file, onRow, onProgress = () => {}, options = {}) {
    const delimiter = options.delimiter || await sniffText(file);
    const probe = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    const textDecoder = new TextDecoder(detectEncoding(probe));
    const reader = file.stream().getReader();
    const byWhitespace = delimiter === 'whitespace';

    let cell = '';
    let cells = [];
    let inQuotes = false;
    let quotePending = false; // saw a quote inside a quoted cell, waiting to see if it's doubled
    let rowCount = 0;
    let bytesRead = 0;
    let skipLF = false;
    let atStart = true;
    let chunks = 0;

    function endCell() {
      if (cells.length >= MAX_COLUMNS) throw Error('More than 128 input columns. Select a narrower spreadsheet.');
      cells.push(cell);
      cell = '';
    }

    function endRow() {
      endCell();
      if (cells.some((v) => String(v).trim())) {
        rowCount++;
        if (rowCount > MAX_ROWS) throw Error('File has over 5 million rows; split the dataset.');
        const row = cells;
        cells = [];
        onRow(row, rowCount);
      } else {
        cells = [];
      }
    }

    function addChar(ch) {
      cell += ch;
      if (cell.length > MAX_CELL_CHARS) throw Error('One cell exceeds 12,000 characters.');
    }

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytesRead += value.length;

        const text = textDecoder.decode(value, { stream: true });
        for (let i = 0; i < text.length; i++) {
          const ch = text[i];

          if (atStart) {
            atStart = false;
            if (ch === '﻿') continue;
          }
          if (skipLF) {
            skipLF = false;
            if (ch === '\n') continue;
          }

          if (inQuotes) {
            if (quotePending) {
              quotePending = false;
              if (ch === '"') {
                cell += '"';
                continue;
              }
              inQuotes = false; // that quote closed the cell; handle ch normally below
            } else if (ch === '"') {
              quotePending = true;
              continue;
            } else {
              addChar(ch);
              continue;
            }
          }

          if (ch === '"' && cell.length === 0) {
            inQuotes = true;
            continue;
          }
          if (ch === '\n' || ch === '\r') {
            if (ch === '\r') skipLF = true;
            endRow();
            continue;
          }
          const isSeparator = byWhitespace ? (ch === ' ' || ch === '\t') : ch === delimiter;
          if (isSeparator) {
            if (byWhitespace && cell.length === 0) continue; // collapse runs of spaces
            endCell();
            continue;
          }
          addChar(ch);
        }

        if (++chunks % 8 === 0) {
          onProgress(Math.min(100, Math.round(bytesRead / file.size * 100)));
          await yieldToBrowser();
        }
      }

      cell += textDecoder.decode();
      if (inQuotes && !quotePending) throw Error('Unterminated quoted value in delimited file.');
      if (cell.length || cells.length) endRow();

      onProgress(100);
      return { rows: rowCount, delimiter };
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  // ---- XLSX (streamed) ----

  async function zipEntries(file) {
    let index = xlsxCache.get(file);
    if (index) return index;

    const tailStart = Math.max(0, file.size - 66000);
    const tail = new Uint8Array(await file.slice(tailStart).arrayBuffer());
    const tailView = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tailView.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw Error('Invalid XLSX ZIP directory.');

    const count = tailView.getUint16(eocd + 10, true);
    const dirSize = tailView.getUint32(eocd + 12, true);
    const dirOffset = tailView.getUint32(eocd + 16, true);
    if (count > MAX_XLSX_ENTRIES || dirOffset + dirSize > file.size) throw Error('XLSX ZIP directory is invalid or too large.');

    const dir = new Uint8Array(await file.slice(dirOffset, dirOffset + dirSize).arrayBuffer());
    const view = new DataView(dir.buffer, dir.byteOffset, dir.byteLength);
    const entries = new Map();
    let p = 0;

    for (let i = 0; i < count; i++) {
      if (p + 46 > dir.length || view.getUint32(p, true) !== 0x02014b50) throw Error('Malformed XLSX ZIP entry.');

      const flags = view.getUint16(p + 8, true);
      const method = view.getUint16(p + 10, true);
      const crc = view.getUint32(p + 16, true);
      const comp = view.getUint32(p + 20, true);
      const size = view.getUint32(p + 24, true);
      const nameLen = view.getUint16(p + 28, true);
      const extraLen = view.getUint16(p + 30, true);
      const commentLen = view.getUint16(p + 32, true);
      const local = view.getUint32(p + 42, true);

      if (p + 46 + nameLen + extraLen + commentLen > dir.length) throw Error('Truncated XLSX central directory.');
      const name = decoder.decode(dir.subarray(p + 46, p + 46 + nameLen));
      p += 46 + nameLen + extraLen + commentLen;

      if (name.includes('..') || name.startsWith('/') || (flags & 1) || ![0, 8].includes(method)) {
        throw Error('Encrypted, traversing or unsupported ZIP entry.');
      }
      if (entries.has(name)) throw Error('Duplicate XLSX entry name.');
      entries.set(name, { name, method, comp, size, local, crc });
    }

    index = { entries, sheets: null, strings: null };
    xlsxCache.set(file, index);
    return index;
  }

  async function entryStream(file, entry, maxBytes) {
    if (!entry) throw Error('A required XLSX worksheet or metadata entry is missing.');
    if (entry.size > maxBytes) {
      throw Error(`XLSX part is larger than the safe ${Math.floor(maxBytes / 1048576)} MiB decompressed limit.`);
    }

    const header = new DataView(await file.slice(entry.local, entry.local + 30).arrayBuffer());
    if (header.byteLength !== 30 || header.getUint32(0, true) !== 0x04034b50) throw Error('Invalid XLSX ZIP local header.');

    const offset = entry.local + 30 + header.getUint16(26, true) + header.getUint16(28, true);
    if (offset + entry.comp > file.size) throw Error('XLSX ZIP content is truncated.');

    let stream = file.slice(offset, offset + entry.comp).stream();
    if (entry.method === 8) {
      if (typeof DecompressionStream !== 'function') throw Error('This Chrome version cannot decompress XLSX.');
      stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    }
    return stream;
  }

  async function readEntryText(file, entry, maxBytes) {
    const reader = (await entryStream(file, entry, maxBytes)).getReader();
    const textDecoder = new TextDecoder();
    let bytes = 0;
    let out = '';
    let crc = 0xffffffff;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        bytes += value.length;
        if (bytes > maxBytes) throw Error('XLSX ZIP expanded beyond the safe limit.');
        crc = updateCRC(crc, value);
        out += textDecoder.decode(value, { stream: true });
      }
      if (bytes !== entry.size) throw Error('XLSX part size mismatch.');
      checkCRC(crc, entry);
      return out + textDecoder.decode();
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  function rejectUnsafeXML(value) {
    if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(value)) throw Error('Unsupported XLSX XML declarations.');
    return value;
  }

  function worksheetPath(target) {
    const t = String(target || '').replace(/^\//, '');
    const path = t.startsWith('xl/') ? t : `xl/${t}`;
    if (path.includes('..') || !/^xl\/worksheets\/[\w.-]+\.xml$/i.test(path)) throw Error('Unsupported worksheet reference.');
    return path;
  }

  async function workbookInfo(file) {
    const index = await zipEntries(file);
    if (index.sheets) return index;

    const workbookXml = rejectUnsafeXML(await readEntryText(file, index.entries.get('xl/workbook.xml'), 4 * 1024 * 1024));
    const relsXml = rejectUnsafeXML(await readEntryText(file, index.entries.get('xl/_rels/workbook.xml.rels'), 4 * 1024 * 1024));

    const rels = new Map();
    for (const m of relsXml.matchAll(/<Relationship\b([^>]*?)(?:\/>|>)/gi)) {
      rels.set(attr(m[1], 'Id'), attr(m[1], 'Target'));
    }

    const sheets = [];
    for (const m of workbookXml.matchAll(/<sheet\s([^>]*?)(?:\/>|>)/gi)) {
      const target = rels.get(attr(m[1], 'r:id'));
      if (!target) continue;
      const part = worksheetPath(target);
      if (!index.entries.has(part)) continue;

      sheets.push({ name: attr(m[1], 'name') || `Sheet ${sheets.length + 1}`, part });
      if (sheets.length >= 50) break;
    }

    if (!sheets.length) throw Error('XLSX contains no supported worksheets.');
    index.sheets = sheets;
    return index;
  }

  const T_TAG = /<t\b[^>]*>([\s\S]*?)<\/t>/gi;
  const joinText = (fragment) => Array.from(fragment.matchAll(T_TAG)).map((m) => xmlDecode(m[1])).join('');

  async function sharedStrings(file, index) {
    if (index.strings) return index.strings;

    const entry = index.entries.get('xl/sharedStrings.xml');
    if (!entry) {
      index.strings = [];
      return index.strings;
    }

    const reader = (await entryStream(file, entry, MAX_SHARED_XML_BYTES)).getReader();
    const textDecoder = new TextDecoder();
    const strings = [];
    let buf = '';
    let bytes = 0;
    let chars = 0;
    let crc = 0xffffffff;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        bytes += value.length;
        if (bytes > MAX_SHARED_XML_BYTES) throw Error('Shared strings part is too large.');
        crc = updateCRC(crc, value);
        buf += textDecoder.decode(value, { stream: true });
        if (/<!DOCTYPE|<!ENTITY/i.test(buf.slice(0, 1000))) throw Error('Unsafe XLSX XML.');

        // pull out every complete <si>...</si> currently in the buffer
        for (;;) {
          const start = buf.search(/<si(?:\s|>)/);
          if (start < 0) {
            buf = buf.slice(-40);
            break;
          }
          const end = buf.indexOf('</si>', start);
          if (end < 0) {
            buf = buf.slice(start);
            break;
          }

          const fragment = buf.slice(start, end + 5);
          buf = buf.slice(end + 5);

          const value = joinText(fragment);
          chars += value.length;
          strings.push(value.slice(0, MAX_CELL_CHARS));
          if (strings.length > MAX_SHARED_STRINGS || chars > MAX_SHARED_STRING_CHARS) {
            throw Error('Too many shared strings in XLSX. Save a smaller or CSV version.');
          }
        }
      }

      if (bytes !== entry.size) throw Error('Shared strings size mismatch.');
      checkCRC(crc, entry);
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }

    index.strings = strings;
    return strings;
  }

  function columnIndex(ref) {
    const letters = /^[A-Z]+/i.exec(ref || '');
    if (!letters) return -1;
    let n = 0;
    for (const ch of letters[0].toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
    return n - 1;
  }

  function parseRowXML(fragment, strings) {
    const cells = [];
    let next = 0;

    for (const m of fragment.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gi)) {
      const attrs = m[1];
      const inner = m[2] || '';
      const refCol = columnIndex(attr(attrs, 'r'));
      const col = refCol < 0 ? next : refCol;
      next = col + 1;
      if (col >= MAX_COLUMNS) continue;

      const type = attr(attrs, 't');
      let value = '';
      if (type === 'inlineStr') {
        value = joinText(inner);
      } else {
        const raw = /<v(?:\s+[^>]*)?>([\s\S]*?)<\/v>/.exec(inner)?.[1] || '';
        if (type === 's') value = strings[Number(raw)] ?? '';
        else if (!type || type === 'n') value = raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : xmlDecode(raw);
        else value = xmlDecode(raw);
      }

      cells[col] = typeof value === 'string' ? value.slice(0, MAX_CELL_CHARS) : value;
    }
    return cells;
  }

  async function eachSheetRow(file, part, onRow, onProgress = () => {}) {
    const index = await workbookInfo(file);
    const entry = index.entries.get(part);
    const strings = await sharedStrings(file, index);
    const reader = (await entryStream(file, entry, MAX_SHEET_XML_BYTES)).getReader();
    const textDecoder = new TextDecoder();

    let buf = '';
    let bytesRead = 0;
    let rowNumber = 0;
    let chunks = 0;
    let crc = 0xffffffff;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        bytesRead += value.length;
        if (bytesRead > MAX_SHEET_XML_BYTES) throw Error('Worksheet exceeds 512 MiB of uncompressed XML.');
        crc = updateCRC(crc, value);
        buf += textDecoder.decode(value, { stream: true });
        if (/<!DOCTYPE|<!ENTITY/i.test(buf.slice(0, 1024))) throw Error('Unsafe worksheet XML.');

        for (;;) {
          const start = buf.search(/<row(?:\s|>)/);
          if (start < 0) {
            buf = buf.slice(-20);
            break;
          }
          const end = buf.indexOf('</row>', start);
          if (end < 0) {
            buf = buf.slice(start);
            if (buf.length > 4 * 1024 * 1024) throw Error('Oversized single XLSX row.');
            break;
          }

          const fragment = buf.slice(start, end + 6);
          buf = buf.slice(end + 6);
          rowNumber++;
          if (rowNumber > MAX_ROWS) throw Error('Sheet has over 5 million rows; split the dataset.');
          onRow(parseRowXML(fragment, strings), rowNumber);
        }

        if (++chunks % 16 === 0) {
          onProgress(Math.min(100, Math.round(bytesRead / entry.size * 100)));
          await yieldToBrowser();
        }
      }

      if (bytesRead !== entry.size) throw Error('XLSX worksheet size mismatch.');
      checkCRC(crc, entry);
      onProgress(100);
      return { rows: rowNumber };
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }

  // Reads just enough of the file to get the sheet list and header row.
  async function inspect(file, sheetIndex = 0) {
    const kind = checkFile(file);
    const STOP = {}; // thrown to bail out of the row loop early

    if (kind === 'text') {
      const delimiter = await sniffText(file);
      let headers = [];
      try {
        await eachDelimitedRow(file, (row) => { headers = row; throw STOP; }, () => {}, { delimiter });
      } catch (e) {
        if (e !== STOP) throw e;
      }
      if (headers.length < 2) throw Error('Could not find two or more header columns in the text file.');

      return {
        kind,
        delimiter,
        sheets: [{ name: /\.csv$/i.test(file.name) ? 'CSV' : 'TXT', part: null }],
        sheetIndex: 0,
        headers: headers.slice(0, MAX_COLUMNS)
      };
    }

    const index = await workbookInfo(file);
    if (sheetIndex < 0 || sheetIndex >= index.sheets.length) throw Error('Select a valid worksheet.');

    const sheet = index.sheets[sheetIndex];
    let headers = [];
    try {
      await eachSheetRow(file, sheet.part, (row) => {
        if (row.some((v) => String(v ?? '').trim())) {
          headers = row;
          throw STOP;
        }
      });
    } catch (e) {
      if (e !== STOP) throw e;
    }
    if (headers.length < 2) throw Error('Worksheet does not contain a readable header row.');

    return { kind, sheets: index.sheets, sheetIndex, headers: headers.slice(0, MAX_COLUMNS) };
  }

  // Fixed-grid density aggregation - every valid point gets counted.
  // We track several grid sizes at once and pick the finest one that gives
  // no more than 1500 cells on the map.
  function densityGrid() {
    const sizes = [0.25, 0.5, 1, 2, 4, 8, 16, 32];
    const maxCells = 12000;
    const levels = sizes.map((deg) => ({ deg, cells: new Map(), complete: true }));

    function add(lon, lat) {
      for (const level of levels) {
        if (!level.complete) continue;

        const x = Math.floor((lon + 180) / level.deg);
        const y = Math.floor((lat + 90) / level.deg);
        const key = `${x}_${y}`;
        let cell = level.cells.get(key);
        if (!cell) {
          if (level.cells.size >= maxCells) {
            // too fine for this dataset, drop the level
            level.complete = false;
            level.cells.clear();
            continue;
          }
          cell = { x, y, count: 0, lon: 0, lat: 0 };
          level.cells.set(key, cell);
        }
        cell.count++;
        cell.lon += lon;
        cell.lat += lat;
      }
    }

    function result() {
      const best = levels.find((l) => l.complete && l.cells.size <= 1500);
      if (!best) throw Error('Too many geographic cells to display.');

      const features = [...best.cells.values()]
        .sort((a, b) => a.x - b.x || a.y - b.y)
        .map((c) => ({
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [c.lon / c.count, c.lat / c.count] },
          properties: { grid_id: `${best.deg}_${c.x}_${c.y}`, count: c.count, grid_degrees: best.deg }
        }));
      return { features: Core.validateFeatures(features), gridDegrees: best.deg };
    }

    return { add, result };
  }

  const MERCATOR_HALF = 20037508.342789244;

  function mercatorToLonLat(x, y) {
    return [
      x / MERCATOR_HALF * 180,
      (2 * Math.atan(Math.exp(y / 6378137)) - Math.PI / 2) * 180 / Math.PI
    ];
  }

  async function buildLayer(file, inspection, config, onProgress = () => {}) {
    checkFile(file);

    const headers = inspection.headers.map((v) => String(v ?? '').trim());
    const col = (name) => headers.indexOf(name);
    const latIdx = col(config.lat);
    const lonIdx = col(config.lon);
    if (latIdx < 0 || lonIdx < 0 || latIdx === lonIdx) throw Error('Select different latitude and longitude fields.');

    const geometry = config.geometry || 'Point';
    if (!['Point', 'LineString', 'Polygon'].includes(geometry)) throw Error('Invalid geometry type.');

    const fromMercator = config.sourceCrs === 'EPSG:3857';
    const aggregate = geometry === 'Point' && config.displayMode === 'density';
    const grid = aggregate ? densityGrid() : null;
    const sampler = createSampler();
    const rows = [headers];
    const stats = { rows: 0, valid: 0, invalid: 0, sampled: 0, skipped: 0 };
    let invalidExample = '';
    let headerSeen = false;

    function receive(values, rowIndex) {
      if (values.every((v) => String(v ?? '').trim() === '')) return;

      // first non-blank row is the header (Excel title rows above it are blank)
      if (!headerSeen) {
        headerSeen = true;
        return;
      }
      stats.rows++;

      const latText = String(values[latIdx] ?? '').trim();
      const lonText = String(values[lonIdx] ?? '').trim();
      let lat = Number(latText);
      let lon = Number(lonText);

      if (fromMercator && Number.isFinite(lat) && Number.isFinite(lon)) {
        [lon, lat] = mercatorToLonLat(lon, lat);
      }

      if (!latText || !lonText || !Core.coordinate([lon, lat])) {
        stats.invalid++;
        if (!invalidExample) invalidExample = `row ${rowIndex}`;
        return;
      }

      if (fromMercator) {
        values = values.slice();
        values[latIdx] = String(lat);
        values[lonIdx] = String(lon);
      }
      stats.valid++;

      if (geometry === 'Point') {
        if (aggregate) grid.add(lon, lat);
        else sampler.take({ rowIndex, values });
        return;
      }

      if (rows.length > MAX_GEOMETRY_ROWS) {
        throw Error('Polyline/polygon data exceeds 25,000 coordinate rows. Filter the source file first; lines and polygons are never sampled.');
      }
      rows.push(values);
    }

    if (inspection.kind === 'text') {
      await eachDelimitedRow(file, receive, onProgress, { delimiter: inspection.delimiter });
    } else {
      const index = await workbookInfo(file);
      const sheet = index.sheets[inspection.sheetIndex];
      await eachSheetRow(file, sheet.part, receive, onProgress);
    }

    if (!stats.valid) throw Error('No valid decimal-degree latitude/longitude values in the selected columns.');

    if (aggregate) {
      const result = grid.result();
      stats.sampled = result.features.length;
      stats.skipped = 0;
      stats.aggregated = true;
      stats.gridDegrees = result.gridDegrees;
      return { features: result.features, stats, partial: false, aggregated: true, invalidExample };
    }

    if (geometry === 'Point') rows.push(...sampler.rows().map((r) => r.values));
    stats.sampled = rows.length - 1;
    stats.skipped = stats.valid - stats.sampled;

    const features = Core.rowsToFeatures(rows, { ...config, geometry });
    return { features, stats, partial: stats.skipped > 0, invalidExample };
  }

  const api = Object.freeze({
    MAX_FILE_BYTES,
    SAMPLE_LIMIT,
    checkFile,
    inspect,
    buildLayer,
    sniffDelimiter,
    xmlDecode,
    createSampler
  });

  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.GnssCorsLargeImport = api;
})();
