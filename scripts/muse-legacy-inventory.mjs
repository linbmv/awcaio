// 旧处置存量脱敏盘点（第九轮 R6-P0-1/R7-P1-1/第7项）：
// 只读扫描 DATA_DIR 处置账本（分区+旧全群文件），只输出
// 计数与字段形态（键段数、userId 有无、stateApplied、
// 批准依据、分类、批准说明长度、版本有无），绝不输出
// 姓名/群ID/eventId/说明原文/userId 原文。任何人可在
// 生产数据副本上独立重跑核对，不依赖施工方自述。
// 用法：DATA_DIR=/path/to/data node scripts/muse-legacy-inventory.mjs
// 可选 --date=YYYY-MM-DD 只盘点该业务日条目（第7项核对）。
// 原始证据口径（第十轮 R7-P1-1/第7项）：执行人以
// INVENTORY_EXECUTOR、数据快照时间 SNAPSHOT_AT、脚本提交
// SCRIPT_COMMIT 环境变量注入并随 JSON 输出，原始 stdout
// 整份保存为证据文件，不摘录计数。
import fs from 'node:fs';
import path from 'node:path';

const dataDir = path.resolve(process.env.DATA_DIR || 'data');
const dateFilter = process.argv.find(arg => arg.startsWith('--date='))
  ?.slice('--date='.length) || null;

const counts = {
  files: 0, entries: 0,
  registerOnlyNoVersion: 0,
  registerOnlyNoVersionNoUserId: 0,
  registerOnlyNoVersionWithUserId: 0,
  registerOnlyNoVersionThreeSegmentKey: 0,
  byKeySegments: {}, byApprovalBasis: {}, byClassification: {},
  stateApplied: { true: 0, false: 0, missing: 0 },
  approvalNoteLength: { missing: 0, short: 0, structured: 0 },
  previousNextStateNull: 0,
};
const bump = (obj, key) => { obj[key] = (obj[key] || 0) + 1; };

let names = [];
try {
  names = fs.readdirSync(dataDir).filter(name =>
    /^muse-message-dispositions(\.[a-f0-9]{16})?\.json$/u.test(name));
} catch (error) {
  console.error(`inventory FAILED: cannot read DATA_DIR (${error.code || error.message})`);
  process.exit(1);
}
for (const name of names) {
  const raw = JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'));
  counts.files += 1;
  for (const [key, entry] of Object.entries(raw.entries || {})) {
    if (dateFilter && entry?.date !== dateFilter
      && !key.startsWith(`${dateFilter}|`)) continue;
    counts.entries += 1;
    const segments = key.split('|').length;
    bump(counts.byKeySegments, String(segments));
    if (entry?.registerOnly === true && !entry?.boundMessageVersion) {
      counts.registerOnlyNoVersion += 1;
      if (!entry.userId) counts.registerOnlyNoVersionNoUserId += 1;
      else counts.registerOnlyNoVersionWithUserId += 1;
      if (segments === 3) counts.registerOnlyNoVersionThreeSegmentKey += 1;
      bump(counts.byApprovalBasis, String(entry.approvalBasis || 'missing'));
      bump(counts.byClassification, String(entry.classification || 'missing'));
      if (entry.stateApplied === true) counts.stateApplied.true += 1;
      else if (entry.stateApplied === false) counts.stateApplied.false += 1;
      else counts.stateApplied.missing += 1;
      const note = typeof entry.approvalNote === 'string'
        ? entry.approvalNote.trim() : '';
      if (!note) counts.approvalNoteLength.missing += 1;
      else if (note.length < 4) counts.approvalNoteLength.short += 1;
      else counts.approvalNoteLength.structured += 1;
      if (entry.previousState == null && entry.nextState == null) {
        counts.previousNextStateNull += 1;
      }
    }
  }
}
console.log(JSON.stringify({
  inventory: 'muse-legacy-dispositions',
  dateFilter,
  executor: process.env.INVENTORY_EXECUTOR || null,
  snapshotAt: process.env.SNAPSHOT_AT || null,
  scriptCommit: process.env.SCRIPT_COMMIT || null,
  generatedAt: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}/${process.arch}`,
  ...counts,
}, null, 2));
