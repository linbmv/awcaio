import { deflateRawSync, inflateRawSync } from 'node:zlib';

const LOCAL_FILE_HEADER = 0x04034b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIR = 0x06054b50;
const UTF8_FLAG = 0x0800;
const DEFLATE = 8;
const STORED = 0;
const ZIP64_SIZE_MARKER = 0xffffffff;

const DEFAULT_READ_LIMITS = Object.freeze({
  maxEntries: 128,
  maxCompressedBytes: 10 * 1024 * 1024,
  maxEntryBytes: 8 * 1024 * 1024,
  maxTotalBytes: 16 * 1024 * 1024,
  maxCompressionRatio: 100,
});

function buildCrcTable() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) ? (0xedb88320 ^ (value >>> 1)) : (value >>> 1);
    }
    table[i] = value >>> 0;
  }
  return table;
}

const CRC_TABLE = buildCrcTable();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function findEndOfCentralDirectory(buffer) {
  for (let offset = buffer.length - 22; offset >= 0; offset -= 1) {
    if (buffer.readUInt32LE(offset) === END_OF_CENTRAL_DIR) return offset;
  }
  throw new Error('不是有效的 ZIP/XLSX 文件');
}

function mergeReadLimits(options = {}) {
  return { ...DEFAULT_READ_LIMITS, ...(options.limits || options) };
}

function assertWithinBuffer(offset, length, totalLength, label) {
  if (offset < 0 || length < 0 || offset + length > totalLength) {
    throw new Error(`ZIP ${label} 越界`);
  }
}

function assertEntryWithinLimits(entry, limits) {
  if (entry.compressedSize === ZIP64_SIZE_MARKER || entry.uncompressedSize === ZIP64_SIZE_MARKER) {
    throw new Error('不支持 ZIP64 XLSX 文件');
  }
  if (entry.compressedSize > limits.maxCompressedBytes) {
    throw new Error(`ZIP entry 压缩后过大: ${entry.name}`);
  }
  if (entry.uncompressedSize > limits.maxEntryBytes) {
    throw new Error(`ZIP entry 解压后过大: ${entry.name}`);
  }
  if (entry.uncompressedSize > 0 && entry.compressedSize === 0) {
    throw new Error(`ZIP entry 压缩大小无效: ${entry.name}`);
  }
  const ratio = entry.compressedSize ? entry.uncompressedSize / entry.compressedSize : 1;
  if (ratio > limits.maxCompressionRatio) {
    throw new Error(`ZIP entry 压缩比异常: ${entry.name}`);
  }
}

function verifyInflatedEntry(entry, content) {
  if (content.length !== entry.uncompressedSize) {
    throw new Error(`ZIP entry 解压大小不匹配: ${entry.name}`);
  }
  if (crc32(content) !== entry.crc) {
    throw new Error(`ZIP entry CRC 校验失败: ${entry.name}`);
  }
}

function inflateEntry(buffer, entry, limits) {
  const localOffset = entry.localHeaderOffset;
  assertWithinBuffer(localOffset, 30, buffer.length, '本地文件头');
  if (buffer.readUInt32LE(localOffset) !== LOCAL_FILE_HEADER) {
    throw new Error(`ZIP 本地文件头损坏: ${entry.name}`);
  }

  const nameLength = buffer.readUInt16LE(localOffset + 26);
  const extraLength = buffer.readUInt16LE(localOffset + 28);
  const dataOffset = localOffset + 30 + nameLength + extraLength;
  assertWithinBuffer(dataOffset, entry.compressedSize, buffer.length, 'entry 数据');
  const compressed = buffer.subarray(dataOffset, dataOffset + entry.compressedSize);

  let content;
  if (entry.method === STORED) content = Buffer.from(compressed);
  else if (entry.method === DEFLATE) {
    content = inflateRawSync(compressed, { maxOutputLength: entry.uncompressedSize || limits.maxEntryBytes });
  } else {
    throw new Error(`不支持的 ZIP 压缩方式: ${entry.method}`);
  }

  verifyInflatedEntry(entry, content);
  return content;
}

function parseCentralDirectory(buffer, offset, totalEntries) {
  const entries = [];
  let cursor = offset;
  for (let index = 0; index < totalEntries; index += 1) {
    assertWithinBuffer(cursor, 46, buffer.length, '中央目录');
    if (buffer.readUInt32LE(cursor) !== CENTRAL_FILE_HEADER) {
      throw new Error('ZIP 中央目录损坏');
    }

    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    assertWithinBuffer(cursor + 46, nameLength + extraLength + commentLength, buffer.length, '中央目录条目');
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    entries.push({
      name,
      method: buffer.readUInt16LE(cursor + 10),
      crc: buffer.readUInt32LE(cursor + 16),
      compressedSize: buffer.readUInt32LE(cursor + 20),
      uncompressedSize: buffer.readUInt32LE(cursor + 24),
      localHeaderOffset: buffer.readUInt32LE(cursor + 42),
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function readZipEntries(input, options = {}) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const limits = mergeReadLimits(options);
  if (buffer.length > limits.maxCompressedBytes) {
    throw new Error('ZIP/XLSX 文件过大');
  }

  const eocdOffset = findEndOfCentralDirectory(buffer);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  if (totalEntries > limits.maxEntries) {
    throw new Error(`ZIP entry 数不能超过 ${limits.maxEntries}`);
  }

  const centralOffset = buffer.readUInt32LE(eocdOffset + 16);
  assertWithinBuffer(centralOffset, 0, buffer.length, '中央目录偏移');
  const entries = parseCentralDirectory(buffer, centralOffset, totalEntries);
  let totalBytes = 0;
  const result = new Map();
  for (const entry of entries) {
    assertEntryWithinLimits(entry, limits);
    totalBytes += entry.uncompressedSize;
    if (totalBytes > limits.maxTotalBytes) {
      throw new Error(`ZIP 总解压大小不能超过 ${limits.maxTotalBytes} 字节`);
    }
    result.set(entry.name, inflateEntry(buffer, entry, limits));
  }
  return result;
}

function localHeader(nameBuffer, compressed, original, crc) {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL_FILE_HEADER, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(UTF8_FLAG, 6);
  header.writeUInt16LE(DEFLATE, 8);
  header.writeUInt32LE(crc, 14);
  header.writeUInt32LE(compressed.length, 18);
  header.writeUInt32LE(original.length, 22);
  header.writeUInt16LE(nameBuffer.length, 26);
  return header;
}

function centralHeader(file) {
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL_FILE_HEADER, 0);
  header.writeUInt16LE(20, 4);
  header.writeUInt16LE(20, 6);
  header.writeUInt16LE(UTF8_FLAG, 8);
  header.writeUInt16LE(DEFLATE, 10);
  header.writeUInt32LE(file.crc, 16);
  header.writeUInt32LE(file.compressed.length, 20);
  header.writeUInt32LE(file.original.length, 24);
  header.writeUInt16LE(file.nameBuffer.length, 28);
  header.writeUInt32LE(file.offset, 42);
  return Buffer.concat([header, file.nameBuffer]);
}

function endOfCentralDirectory(entryCount, centralSize, centralOffset) {
  const header = Buffer.alloc(22);
  header.writeUInt32LE(END_OF_CENTRAL_DIR, 0);
  header.writeUInt16LE(entryCount, 8);
  header.writeUInt16LE(entryCount, 10);
  header.writeUInt32LE(centralSize, 12);
  header.writeUInt32LE(centralOffset, 16);
  return header;
}

function normalizeZipFiles(files = {}) {
  return Object.entries(files)
    .filter(([name]) => name)
    .map(([name, content]) => {
      const original = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
      const compressed = deflateRawSync(original);
      return {
        nameBuffer: Buffer.from(name, 'utf8'),
        original,
        compressed,
        crc: crc32(original),
        offset: 0,
      };
    });
}

function buildZip(files = {}) {
  const normalized = normalizeZipFiles(files);
  const localParts = [];
  let offset = 0;

  for (const file of normalized) {
    file.offset = offset;
    const header = localHeader(file.nameBuffer, file.compressed, file.original, file.crc);
    const part = Buffer.concat([header, file.nameBuffer, file.compressed]);
    localParts.push(part);
    offset += part.length;
  }

  const centralParts = normalized.map(file => centralHeader(file));
  const central = Buffer.concat(centralParts);
  const eocd = endOfCentralDirectory(normalized.length, central.length, offset);
  return Buffer.concat([...localParts, central, eocd]);
}

export { buildZip, readZipEntries };
