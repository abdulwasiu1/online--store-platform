// tiny xlsx reader/writer, no SheetJS (nothing remote)
// does normal sheets, shared strings, inline strings, numbers. zip entries stored or deflated
// (chrome's DecompressionStream does the inflate). macros/formulas/links are ignored on purpose
(() => {
  "use strict";

  const ENC = new TextEncoder();
  const Dec = new TextDecoder();

  let MAX_IMPORT_BYTES = 8500000;
  const MAX_ENTRY_BYTES = 12000000;
  const MAX_TOTAL_BYTES = 25000000;

  function escXml(s){
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  // like getElementsByTagName but ignore the namespace
  const tagsNamed = (node, name) =>
    Array.from(node.getElementsByTagName("*")).filter((n) => n.localName === name);

  // 0 -> A, 25 -> Z, 26 -> AA
  function colLetters(index) {
    let s = '';
    for (let n = index + 1; n; n = Math.floor((n - 1) / 26)){
      s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    }
    return s;
  }

  function colIdx_(ref) {
    let n = 0;
    for(const ch of String(ref).match(/^[A-Z]+/)?.[0] || "") n = n * 26 + ch.charCodeAt(0) - 64;
    return n - 1;
  }

  function cellXml(value, rowIdx, colIdx) {
    if(value == null || value === '') return "";
    const ref = `${colLetters(colIdx)}${rowIdx + 1}`;
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`;

    let str = String(value).slice(0, 32000);
    if (/^\s*[=+@-]/.test(str)) str = "'" + str; // so excel doesnt treat it as formula
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escXml(str)}</t></is></c>`;
  }

  function sheetXML(rows) {
    const body = rows.slice(0, 4500).map((cells, i) => {
      const cellsXml = cells.slice(0, 35).map((v, j) => cellXml(v, i, j)).join('');
      return `<row r="${i + 1}">${cellsXml}</row>`;
    }).join("");
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
  }

  let CRC_TABLE = new Uint32Array(256);
  for(let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    CRC_TABLE[i] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 255] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  // plain stored zip (no compression)
  function storeZip(files) {
    const locParts = [];
    let cenParts = [];
    let offset = 0;

    for (const [name, content] of files){
      let nmBytes = ENC.encode(name);
      const data = typeof content === 'string' ? ENC.encode(content) : content;
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034B50, true);
      local.setUint16(4, 20,true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint32(14,crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22,data.length, true);
      local.setUint16(26, nmBytes.length, true);
      locParts.push(new Uint8Array(local.buffer),nmBytes, data);

      const central = new DataView(new ArrayBuffer(46));
      central.setUint32(0, 0x02014B50, true);
      central.setUint16(4, 20, true);
      central.setUint16(6, 20, true);
      central.setUint16(8, 0x0800, true);
      central.setUint32(16, crc, true);
      central.setUint32(20, data.length, true);
      central.setUint32(24, data.length, true);
      central.setUint16(28,nmBytes.length, true);
      central.setUint32(42, offset,true);
      cenParts.push(new Uint8Array(central.buffer), nmBytes);

      offset += 30 + nmBytes.length + data.length;
    }

    const centralSize = cenParts.reduce((n, part) => n + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true);
    end.setUint16(8,files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16,offset,true);

    return new Blob([...locParts, ...cenParts,new Uint8Array(end.buffer)], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    });
  }

  function writeXlsx(sheets) {
    if (!Array.isArray(sheets) || !sheets.length || sheets.length > 10) throw new Error('Invalid Excel sheet count.');

    const overrides = sheets.map((_, i) =>
      `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    ).join('');
    let sheetTags = sheets.map((s, i) =>
      `<sheet name="${escXml(String(s.name).slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    ).join("");
    const relTags = sheets.map((_, i) =>
      `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
    ).join('');

    const files = [
      ['[Content_Types].xml',
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        overrides +
        '</Types>'],
      ['_rels/.rels',
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        "</Relationships>"],
      ['xl/workbook.xml',
        '<?xml version="1.0" encoding="UTF-8"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets>${sheetTags}</sheets></workbook>`],
      ['xl/_rels/workbook.xml.rels',
        '<?xml version="1.0" encoding="UTF-8"?>' +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relTags}</Relationships>`]
    ];

    sheets.forEach((s, i) => files.push([`xl/worksheets/sheet${i + 1}.xml`, sheetXML(s.rows)]));
    return storeZip(files);
  }

  // we only pull out workbook, rels, sharedstrings and the sheets
  const WANTED = /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/;

  async function unzip(bytes) {
    if(bytes.length > MAX_IMPORT_BYTES) throw new Error('Excel file exceeds the 8 MB import limit.');
    let view = new DataView(bytes.buffer,bytes.byteOffset, bytes.byteLength);

    let EOCD = -1;
    for(let p = bytes.length - 22; p >= Math.max(0, bytes.length - 66000); p--) {
      if(view.getUint32(p,true) === 0x06054B50) { EOCD = p; break; }
    }
    if(EOCD < 0) throw new Error('Not a valid XLSX ZIP container.');

    const count = view.getUint16(EOCD + 10, true);
    const dirOffset = view.getUint32(EOCD + 16, true);
    if(count > 150 || dirOffset >= bytes.length) throw new Error('Excel archive contains too many entries.');

    const files = new Map();
    let pos = dirOffset;
    let total = 0;

    for(let i = 0; i < count; i++) {
      if(pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014B50) throw new Error('Invalid XLSX central directory.');

      let flags = view.getUint16(pos + 8, true);
      const method = view.getUint16(pos + 10, true);
      const crc = view.getUint32(pos + 16, true);
      const compressed = view.getUint32(pos + 20, true);
      const size = view.getUint32(pos + 24,true);
      const nameLen = view.getUint16(pos + 28, true);
      let extraLen = view.getUint16(pos + 30, true);
      let commentLen = view.getUint16(pos + 32, true);
      const localOffset = view.getUint32(pos + 42, true);
      const name = Dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;

      if (name.includes("..") || name.startsWith('/') || (flags & 1)) throw new Error('Unsupported Excel archive entry.');
      total += size;
      if(size > MAX_ENTRY_BYTES || compressed > MAX_IMPORT_BYTES || total > MAX_TOTAL_BYTES) {
        throw new Error('Excel archive is too large to process.');
      }
      if (!WANTED.test(name)) continue;

      if(localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034B50) throw new Error("Invalid ZIP entry header.");
      let start = localOffset + 30 + view.getUint16(localOffset + 26,true) + view.getUint16(localOffset + 28, true);
      if (start + compressed > bytes.length) throw new Error('Truncated ZIP entry.');

      const raw = bytes.subarray(start, start + compressed);
      let data;
      if (method === 0) {
        data = raw;
      } else if (method === 8) {
        if (typeof DecompressionStream !== 'function') throw new Error("Chrome 116 or later is required for compressed Excel import.");
        const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } else {
        throw new Error("Unsupported XLSX compression.");
      }

      if (data.length !== size || crc32(data) !== crc) throw new Error("XLSX entry checksum/size mismatch.");
      files.set(name, Dec.decode(data));
    }
    return files;
  }

  function parseXML(source){
    if (!source || /<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Unsupported Excel XML content.');
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if(doc.getElementsByTagName('parsererror').length) throw new Error('Malformed Excel XML.');
    return doc;
  }

  function txtOf(node){
    return Array.from(node?.getElementsByTagName('*') || [])
      .filter((e) => e.localName === 't')
      .map((e) => e.textContent || "")
      .join("");
  }

  function parseSheet(source, SST) {
    const doc = parseXML(source);
    const result = [];

    for(const row of tagsNamed(doc, 'row').slice(0, 4001)) {
      const values = [];
      let next = 0;

      for (const cell of Array.from(row.children).filter((e) => e.localName === "c")) {
        const refCol = colIdx_(cell.getAttribute("r"));
        const idx = refCol < 0 ? next : refCol;
        if (idx > 50) continue;

        let type = cell.getAttribute('t') || 'n';
        let value = '';
        if (type === 'inlineStr'){
          value = txtOf(cell);
        } else {
          const raw = Array.from(cell.children).find((x) => x.localName === 'v')?.textContent || "";
          if(type === 's') value = SST[Number(raw)] || '';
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

  async function readXlsx(buffer){
    const files = await unzip(new Uint8Array(buffer));
    let workbook = parseXML(files.get("xl/workbook.xml"));
    const relsDoc = parseXML(files.get("xl/_rels/workbook.xml.rels"));

    const rels = new Map();
    for(let r of tagsNamed(relsDoc, "Relationship")) rels.set(r.getAttribute('Id'),r.getAttribute('Target'));

    const SST = files.has('xl/sharedStrings.xml')
      ? tagsNamed(parseXML(files.get("xl/sharedStrings.xml")), "si").map(txtOf)
      : [];

    const output = [];
    for(const sheet of tagsNamed(workbook, "sheet").slice(0, 10)) {
      const rid = sheet.getAttribute('r:id') ||
        sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
      const target = rels.get(rid);
      if (!target) continue;

      let path;
      if (target.startsWith('/')) path = target.slice(1);
      else if (target.startsWith('xl/')) path = target;
      else path = 'xl/' + target;

      const xmlText = files.get(path);
      if(xmlText) {
        output.push({
          name: (sheet.getAttribute('name') || "Sheet").slice(0, 31),
          rows: parseSheet(xmlText, SST)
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
