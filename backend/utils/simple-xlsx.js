import { buildZip, readZipEntries } from './simple-zip.js';

const SHEET_PATH = 'xl/worksheets/sheet1.xml';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unescapeXml(value) {
  return String(value ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function columnNameToIndex(columnName) {
  let result = 0;
  for (const ch of String(columnName || '')) {
    result = result * 26 + ch.charCodeAt(0) - 64;
  }
  return result - 1;
}

function indexToColumnName(index) {
  let value = index + 1;
  let column = '';
  while (value > 0) {
    const mod = (value - 1) % 26;
    column = String.fromCharCode(65 + mod) + column;
    value = Math.floor((value - mod) / 26);
  }
  return column;
}

function parseSharedStrings(xml = '') {
  const strings = [];
  for (const match of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const parts = [...match[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)]
      .map(part => unescapeXml(part[1]));
    strings.push(parts.join(''));
  }
  return strings;
}

function readTagValue(xml = '', tagName = 'v') {
  const match = xml.match(new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`));
  return match ? unescapeXml(match[1]) : '';
}

function parseCellValue(cellXml, cellAttrs, sharedStrings) {
  const typeMatch = cellAttrs.match(/\bt="([^"]+)"/);
  const type = typeMatch ? typeMatch[1] : '';
  if (type === 'inlineStr') return readTagValue(cellXml, 't');

  const raw = readTagValue(cellXml, 'v');
  if (type === 's') {
    const index = Number(raw);
    return Number.isInteger(index) ? (sharedStrings[index] || '') : '';
  }
  if (type === 'b') return raw === '1' ? 'TRUE' : 'FALSE';
  return raw;
}

function parseSheetRows(xml = '', sharedStrings = []) {
  const rows = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const ref = (cellMatch[1].match(/\br="([A-Z]+)\d+"/) || [])[1];
      if (!ref) continue;
      const index = columnNameToIndex(ref);
      row[index] = parseCellValue(cellMatch[2], cellMatch[1], sharedStrings);
    }
    rows.push(row.map(value => value ?? ''));
  }
  return rows;
}

function resolveFirstSheetPath(entries) {
  if (entries.has(SHEET_PATH)) return SHEET_PATH;
  const fallback = [...entries.keys()].find(name => /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  if (!fallback) throw new Error('XLSX 中找不到工作表');
  return fallback;
}

function readFirstSheetRows(input, options = {}) {
  const entries = readZipEntries(input, options.zip || options);
  const sharedXml = entries.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  const sheetXml = entries.get(resolveFirstSheetPath(entries))?.toString('utf8') || '';
  return parseSheetRows(sheetXml, parseSharedStrings(sharedXml));
}

function buildSheetXml(rows = []) {
  const sheetRows = rows.map((row, rowIndex) => {
    const cells = row.map((value, colIndex) => {
      if (value === null || value === undefined || value === '') return '';
      const ref = `${indexToColumnName(colIndex)}${rowIndex + 1}`;
      return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(value)}</t></is></c>`;
    }).join('');
    return `<row r="${rowIndex + 1}">${cells}</row>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`;
}

function buildWorkbookXml(sheetName) {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
}

function buildContentTypesXml() {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
}

function writeWorkbookRows(rows = [], sheetName = 'Contacts') {
  return buildZip({
    '[Content_Types].xml': buildContentTypesXml(),
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': buildWorkbookXml(sheetName),
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf/></cellXfs></styleSheet>`,
    [SHEET_PATH]: buildSheetXml(rows),
  });
}

export { readFirstSheetRows, writeWorkbookRows };
