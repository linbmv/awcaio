/**
 * Directory 卡片状态颜色派生。
 *
 * 单一权威：根据联系人字段裁定 6 种颜色，且决定排序优先级。
 * 颜色判定优先级：黑 > 红 > 绿 > 浅紫 > 黄 > 灰
 * 排序优先级（用户偏好）：绿 > 浅紫 > 黄 > 灰 > 红 > 黑
 */

export const DIRECTORY_CARD_COLORS = Object.freeze({
  GREEN: 'green',     // 受浸会众
  PURPLE: 'purple',   // 决志未受浸
  YELLOW: 'yellow',   // 福音朋友
  GRAY: 'gray',       // 兜底
  RED: 'red',         // 离开聚会
  BLACK: 'black',     // 归回天家
});

/**
 * 排序权重越小越靠前。
 * 用户偏好顺序：绿 > 浅紫 > 黄 > 灰 > 红 > 黑
 */
const SORT_WEIGHT = Object.freeze({
  [DIRECTORY_CARD_COLORS.GREEN]: 0,
  [DIRECTORY_CARD_COLORS.PURPLE]: 1,
  [DIRECTORY_CARD_COLORS.YELLOW]: 2,
  [DIRECTORY_CARD_COLORS.GRAY]: 3,
  [DIRECTORY_CARD_COLORS.RED]: 4,
  [DIRECTORY_CARD_COLORS.BLACK]: 5,
});

/**
 * 联系人 → 颜色裁定。判定优先级（决定显示哪个色，与排序无关）：
 * 1. 归天 → 黑
 * 2. 离开 → 红
 * 3. 受浸 + 仍在 → 绿
 * 4. 决志未受浸 → 浅紫
 * 5. 福音朋友 → 黄
 * 6. 兜底 → 灰
 */
export function resolveDirectoryCardColor(contact = {}) {
  if (contact?.churchStatus === 'deceased') return DIRECTORY_CARD_COLORS.BLACK;
  if (contact?.churchStatus === 'left') return DIRECTORY_CARD_COLORS.RED;
  if (contact?.baptized === true) return DIRECTORY_CARD_COLORS.GREEN;
  if (contact?.decided === true && contact?.baptized !== true) return DIRECTORY_CARD_COLORS.PURPLE;
  if (contact?.faithCategory === 'gospel_friend') return DIRECTORY_CARD_COLORS.YELLOW;
  return DIRECTORY_CARD_COLORS.GRAY;
}

const COLOR_LABEL = Object.freeze({
  [DIRECTORY_CARD_COLORS.GREEN]: '受浸会众',
  [DIRECTORY_CARD_COLORS.PURPLE]: '决志未受浸',
  [DIRECTORY_CARD_COLORS.YELLOW]: '福音朋友',
  [DIRECTORY_CARD_COLORS.GRAY]: '待补充',
  [DIRECTORY_CARD_COLORS.RED]: '离开聚会',
  [DIRECTORY_CARD_COLORS.BLACK]: '归回天家',
});

export function directoryCardColorLabel(color) {
  return COLOR_LABEL[color] || COLOR_LABEL[DIRECTORY_CARD_COLORS.GRAY];
}

export function directoryCardSortWeight(color) {
  return SORT_WEIGHT[color] ?? Number.MAX_SAFE_INTEGER;
}

/**
 * 联系人列表按用户偏好排序：绿 > 浅紫 > 黄 > 灰 > 红 > 黑。
 * 同色组内按 displayName 升序（中文 localeCompare）。
 *
 * 不修改原数组。
 */
export function sortContactsByDirectoryColor(contacts = []) {
  return [...contacts].sort((a, b) => {
    const wa = directoryCardSortWeight(resolveDirectoryCardColor(a));
    const wb = directoryCardSortWeight(resolveDirectoryCardColor(b));
    if (wa !== wb) return wa - wb;
    return String(a?.displayName || '').localeCompare(String(b?.displayName || ''), 'zh-CN');
  });
}

export default {
  DIRECTORY_CARD_COLORS,
  resolveDirectoryCardColor,
  directoryCardColorLabel,
  directoryCardSortWeight,
  sortContactsByDirectoryColor,
};
