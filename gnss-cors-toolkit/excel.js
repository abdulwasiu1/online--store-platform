// Minimal offline XLSX reader/writer (no SheetJS, nothing loaded remotely).
// Handles plain worksheets, shared strings, inline strings and numbers in
// stored or deflated ZIP entries. Decompression uses Chrome's DecompressionStream.
// Macros, formulas, external links and embedded objects are ignored on purpose.
(() => {
  'use strict';

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const MAX_IMPORT_BYTES = 8500000;
  const MAX_ENTRY_BYTES = 12000000;
  const MAX_TOTAL_BYTES = 25000000;

  function xmlEscape(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  // getElementsByTagName with namespaces ignored
  const byLocalName = (node, name) =>
    Array.from(node.getElementsByTagName('*')).filter((n) => n.localName === name);

  // 0 -> A, 25 -> Z, 26 -> AA
  function columnLetters(index) {
    let s = '';
    for (let n = index + 1; n; n = Math.floor((n - 1) / 26)) {
      s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    }
    return s;
  }

  function columnIndex(ref) {
    let n = 0;
    for (const ch of String(ref).match(/^[A-Z]+/)?.[0] || '') n = n * 26 + ch.charCodeAt(0) - 64;
    return n - 1;
  }

  function cellXML(value, rowIdx, colIdx) {
    if (value == null || value === '') return '';
    const ref = `${columnLetters(colIdx)}${rowIdx + 1}`;
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;

    let str = String(value).slice(0, 32000);
    if (/^\s*[=+@-]/.test(str)) str = "'" + str; // never write something Excel reads as a formula
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(str)}</t></is></c>`;
  }

  function sheetXML(rows) {
    const body = rows.slice(0, 4500).map((cells, i) => {
      const cellsXml = cells.slice(0, 35).map((v, j) => cellXML(v, i, j)).join('');
      return `<row r="${i + 1}">${cellsXml}</row>`;
    }).join('');
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
  }

  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const b of bytes) crc = crcTable[(crc ^ b) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  // Writes an uncompressed (stored) ZIP.
  function zipStore(files) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const [name, content] of files) {
      const nameBytes = encoder.encode(name);
      const data = typeof content === 'string' ? encoder.encode(content) : content;
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true);
      localParts.push(new Uint8Array(local.buffer), nameBytes, data);

      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014b50, true);
      central.setUint16(4, 20, true);
      central.setUint16(6, 20, true);
      central.setUint16(8, 0x0800, true);
      central.setUint32(16, crc, true);
      central.setUint32(20, data.length, true);
      central.setUint32(24, data.length, true);
      central.setUint16(28, nameBytes.length, true);
      central.setUint32(42, offset, true);
      centralParts.push(new Uint8Array(central.buffer), nameBytes);

      offset += 30 + nameBytes.length + data.length;
    }

    const centralSize = centralParts.reduce((n, part) => n + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);

    return new Blob([...localParts, ...centralParts, new Uint8Array(end.buffer)], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
  }

  function writeXlsx(sheets) {
    if (!Array.isArray(sheets) || !sheets.length || sheets.length > 10) throw new Error('Invalid Excel sheet count.');

    const sheetOverrides = sheets.map((_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    ).join('');
    const sheetEntries = sheets.map((s, i) =>
      `<sheet name="${xmlEscape(String(s.name).slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    ).join('');
    const sheetRels = sheets.map((_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    ).join('');

    const files = [
      ['[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheetOverrides +
        '</Types>'],
      ['_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>'],
      ['xl/workbook.xml',
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${sheetEntries}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels',
        '<?xml version="1.0" encoding="UTF-8"?>' +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetRels}</Relationships>`]
    ];

    sheets.forEach((s, i) => files.push([`xl/worksheets/sheet${i + 1}.xml`, sheetXML(s.rows)]));
    return zipStore(files);
  }

  // Only the workbook, its rels, shared strings and worksheets are extracted.
  const WANTED_ENTRY = /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/;

  async function unzip(bytes) {
    if (bytes.length > MAX_IMPORT_BYTES) throw new Error('Excel file exceeds the 8 MB import limit.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

    let eocd = -1;
    for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 66000); p--) {
      if (view.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
    }
    if (eocd < 0) throw new Error('Not a valid XLSX ZIP container.');

    const count = view.getUint16(eocd + 10, true);
    const dirOffset = view.getUint32(eocd + 16, true);
    if (count > 150 || dirOffset >= bytes.length) throw new Error('Excel archive contains too many entries.');

    const files = new Map();
    let pos = dirOffset;
    let total = 0;

    for (let i = 0; i < count; i++) {
      if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) throw new Error('Invalid XLSX central directory.');

      const flags = view.getUint16(pos + 8, true);
      const method = view.getUint16(pos + 10, true);
      const crc = view.getUint32(pos + 16, true);
      const compressed = view.getUint32(pos + 20, true);
      const size = view.getUint32(pos + 24, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const localOffset = view.getUint32(pos + 42, true);
      const name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;

      if (name.includes('..') || name.startsWith('/') || (flags & 1)) throw new Error('Unsupported Excel archive entry.');
      total += size;
      if (size > MAX_ENTRY_BYTES || compressed > MAX_IMPORT_BYTES || total > MAX_TOTAL_BYTES) {
        throw new Error('Excel archive is too large to process.');
      }
      if (!WANTED_ENTRY.test(name)) continue;

      if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('Invalid ZIP entry header.');
      const start = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
      if (start + compressed > bytes.length) throw new Error('Truncated ZIP entry.');

      const raw = bytes.subarray(start, start + compressed);
      let data;
      if (method === 0) {
        data = raw;
      } else if (method === 8) {
        if (typeof DecompressionStream !== 'function') throw new Error('Chrome 116 or later is required for compressed Excel import.');
        const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } else {
        throw new Error('Unsupported XLSX compression.');
      }

      if (data.length !== size || crc32(data) !== crc) throw new Error('XLSX entry checksum/size mismatch.');
      files.set(name, decoder.decode(data));
    }
    return files;
  }

  function parseXML(source) {
    if (!source || /<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Unsupported Excel XML content.');
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Malformed Excel XML.');
    return doc;
  }

  function textOf(node) {
    return Array.from(node?.getElementsByTagName('*') || [])
      .filter((e) => e.localName === 't')
      .map((e) => e.textContent || '')
      .join('');
  }

  function parseSheet(source, sharedStrings) {
    const doc = parseXML(source);
    const result = [];

    for (const row of byLocalName(doc, 'row').slice(0, 4001)) {
      const values = [];
      let next = 0;

      for (const cell of Array.from(row.children).filter((e) => e.localName === 'c')) {
        const refCol = columnIndex(cell.getAttribute('r'));
        const idx = refCol < 0 ? next : refCol;
        if (idx > 50) continue;

        const type = cell.getAttribute('t') || 'n';
        let value = '';
        if (type === 'inlineStr') {
          value = textOf(cell);
        } else {
          const raw = Array.from(cell.children).find((x) => x.localName === 'v')?.textContent || '';
          if (type === 's') value = sharedStrings[Number(raw)] || '';
          else if (type === 'n' && raw.trim()) value = Number.isFinite(Number(raw)) ? Number(raw) : raw;
          else value = raw;
        }

        values[idx] = value;
        next = idx + 1;
      }
      result.push(values);
    }
    return result;
  }

  async function readXlsx(buffer) {
    const files = await unzip(new Uint8Array(buffer));
    const workbook = parseXML(files.get('xl/workbook.xml'));
    const relsDoc = parseXML(files.get('xl/_rels/workbook.xml.rels'));

    const rels = new Map();
    for (const r of byLocalName(relsDoc, 'Relationship')) rels.set(r.getAttribute('Id'), r.getAttribute('Target'));

    const sharedStrings = files.has('xl/sharedStrings.xml')
      ? byLocalName(parseXML(files.get('xl/sharedStrings.xml')), 'si').map(textOf)
      : [];

    const output = [];
    for (const sheet of byLocalName(workbook, 'sheet').slice(0, 10)) {
      const rid = sheet.getAttribute('r:id') ||
        sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      const target = rels.get(rid);
      if (!target) continue;

      let path;
      if (target.startsWith('/')) path = target.slice(1);
      else if (target.startsWith('xl/')) path = target;
      else path = 'xl/' + target;

      const xmlText = files.get(path);
      if (xmlText) {
        output.push({
          name: (sheet.getAttribute('name') || 'Sheet').slice(0, 31),
          rows: parseSheet(xmlText, sharedStrings)
        });
      }
    }

    if (!output.length) throw new Error('No readable worksheets found.');
    return output;
  }

  const api = Object.freeze({ readXlsx, writeXlsx });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.GnssCorsExcel = api;
})();
