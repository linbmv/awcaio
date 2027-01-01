// 消息处理失败的持久阻塞证据（第十轮 C-P0-7/R9-P1-2）：
// mapper（未识别标记/编辑流水/普通消息保存失败）、编排器
// （编辑保存成功后撤销/重应用失败）、fetch 历史补入
// （协议编辑原业务日查不到）与 muse gate 共用同一路径
// 函数，读写同源由构造保证，不靠两处各自拼 DATA_DIR 的
// 巧合。文件只记群/业务时间/不透明行 id/失败种类（fetch
// 编辑另记原消息 id 与编辑时间供人工核对），不记正文；
// gate 读到同群同业务日窗条目即 messagesUnavailable
// 阻塞，人工核对后删除该行才解除。原业务日查不到的
// fetch 编辑证据（fetch_edit_original_day_unknown）因
// 原日未知，gate 对该群任何查询日都阻塞，不得只阻塞
// 编辑日。文件不存在即无失败记录；文件损坏 gate 同样
// fail-closed。
import fs from 'node:fs';
import path from 'node:path';

export function messageFailureEvidencePath() {
  return path.join(
    path.resolve(process.env.DATA_DIR || 'data'),
    'unrecognized-marker-failures.jsonl',
  );
}

export function appendMessageFailureEvidence({
  groupId, timestamp, markerId, kind, originalMessageId, editTimestamp,
}) {
  const file = messageFailureEvidencePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const entry = {
    groupId,
    timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
    markerId,
    kind: kind || 'unrecognized_marker_save_failed',
    failedAt: Date.now(),
  };
  if (originalMessageId != null) entry.originalMessageId = originalMessageId;
  if (Number.isFinite(editTimestamp)) entry.editTimestamp = editTimestamp;
  fs.appendFileSync(file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
  return file;
}

// 幂等追加（第十四轮 C-P0-7）：同一群+marker+kind 已有
// 证据时不重复落行（fetch 可被反复调用）；文件损坏时
// 照常追加，gate 对损坏行本就 fail-closed。返回是否新落行。
export function appendMessageFailureEvidenceIfAbsent(evidence) {
  const file = messageFailureEvidencePath();
  try {
    const existing = fs.readFileSync(file, 'utf8');
    const found = existing.split('\n').filter(Boolean).some(line => {
      try {
        const entry = JSON.parse(line);
        return entry.groupId === evidence.groupId
          && entry.markerId === evidence.markerId
          && entry.kind === (evidence.kind
            || 'unrecognized_marker_save_failed');
      } catch { return false; }
    });
    if (found) return false;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  appendMessageFailureEvidence(evidence);
  return true;
}
