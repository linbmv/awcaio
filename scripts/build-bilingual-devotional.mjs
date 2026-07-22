#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import OpenCC from 'opencc-js';

const EXPECTED_DAY_COUNT = 366;
const CHINESE_FIELDS = ['title', 'verse', 'content'];
const ENGLISH_FIELDS = ['title_en', 'verse_en', 'content_en'];
const FORBIDDEN_CONTENT_MARKERS = ['\ufffd', '<script', '<table'];
const converter = OpenCC.Converter({ from: 't', to: 'cn' });

function usage() {
  return '用法: node scripts/build-bilingual-devotional.mjs <raw-json> [<raw-json> ...] [--output-dir <目录>]';
}

function parseArgs(argv) {
  const inputs = [];
  let outputDir = 'static-data';
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--output-dir') {
      outputDir = argv[index + 1];
      index += 1;
      if (!outputDir) throw new Error(`${usage()}\n--output-dir 缺少目录参数`);
      continue;
    }
    if (argument.startsWith('-')) throw new Error(`${usage()}\n未知参数: ${argument}`);
    inputs.push(argument);
  }
  if (!inputs.length) throw new Error(`${usage()}\n至少需要一个原始 JSON 文件`);
  return { inputs, outputDir };
}

function requireText(item, field, identity) {
  const value = String(item?.[field] || '').trim();
  if (!value) throw new Error(`${identity} 缺少 ${field}`);
  for (const marker of FORBIDDEN_CONTENT_MARKERS) {
    if (value.toLowerCase().includes(marker)) {
      throw new Error(`${identity} 的 ${field} 含非法标记 ${marker}`);
    }
  }
  return value;
}

function simplifyChinese(value) {
  return converter(value).replaceAll('上帝', '神');
}

function validateCalendar(payload, inputPath) {
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.data)) {
    throw new Error(`${inputPath} 必须包含 data 数组`);
  }
  if (payload.data.length !== EXPECTED_DAY_COUNT || payload.total_count !== EXPECTED_DAY_COUNT) {
    throw new Error(`${inputPath} 必须完整包含 ${EXPECTED_DAY_COUNT} 天`);
  }

  const ids = new Set();
  const dates = new Set();
  for (const item of payload.data) {
    const identity = String(item?.id || item?.date || '未知日期');
    if (ids.has(item.id) || dates.has(item.date)) throw new Error(`${inputPath} 有重复日期: ${identity}`);
    ids.add(item.id);
    dates.add(item.date);
    for (const field of [...CHINESE_FIELDS, ...ENGLISH_FIELDS]) requireText(item, field, identity);
  }
  if (!ids.has('2-29')) throw new Error(`${inputPath} 缺少 2-29`);
}

function buildPayload(payload) {
  const builtAt = new Date().toISOString();
  const data = payload.data.map(item => {
    const next = { ...item };
    for (const field of CHINESE_FIELDS) next[field] = simplifyChinese(String(item[field]).trim());
    for (const field of ENGLISH_FIELDS) next[field] = String(item[field]).trim();
    next.updated_at = builtAt;
    return next;
  });

  return {
    ...payload,
    data,
    source_languages: ['zh-Hant', 'en'],
    content_languages: ['zh-Hans', 'en'],
    transformations: ['OpenCC t2s', '上帝 -> 神'],
    built_at: builtAt,
  };
}

function validateBuiltPayload(output, source, inputPath) {
  output.data.forEach((item, index) => {
    const identity = String(item.id || item.date || index);
    for (const field of CHINESE_FIELDS) {
      if (String(item[field]).includes('上帝')) {
        throw new Error(`${inputPath} 的 ${identity}.${field} 仍含“上帝”`);
      }
    }
    for (const field of ENGLISH_FIELDS) {
      if (item[field] !== String(source.data[index][field]).trim()) {
        throw new Error(`${inputPath} 的 ${identity}.${field} 在构建中被修改`);
      }
    }
    for (const field of ['content', 'content_en']) {
      if (/(^|\n)(中文|English)(\n|$)/.test(item[field])) {
        throw new Error(`${inputPath} 的 ${identity}.${field} 含语言标签行`);
      }
    }
  });
}

async function buildFile(inputPath, outputDir) {
  const raw = JSON.parse(await fs.readFile(inputPath, 'utf8'));
  validateCalendar(raw, inputPath);
  const output = buildPayload(raw);
  validateCalendar(output, inputPath);
  validateBuiltPayload(output, raw, inputPath);

  await fs.mkdir(outputDir, { recursive: true });
  const outputPath = path.join(outputDir, path.basename(inputPath));
  await fs.writeFile(outputPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8');
  process.stdout.write(`[${output.book_key}] ${output.data.length} 天双语 JSON: ${outputPath}\n`);
}

try {
  const { inputs, outputDir } = parseArgs(process.argv.slice(2));
  for (const inputPath of inputs) await buildFile(inputPath, outputDir);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
