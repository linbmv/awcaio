#!/usr/bin/env bash
# scripts/rollback-phase4-6.sh
# 回滚 Phase 4-6 生产重构（Task 1-5）到基线提交 6f7f9bb
# 使用方式：bash scripts/rollback-phase4-6.sh [--dry-run]

set -euo pipefail

BASELINE_COMMIT="6f7f9bb"
DRY_RUN=false
[ "${1:-}" = "--dry-run" ] && DRY_RUN=true

echo "=== 回滚检查 ==="
echo "基线提交: $BASELINE_COMMIT"
echo "模式: $( [ $DRY_RUN = true ] && echo '试运行（不执行任何变更）' || echo '实际执行')"
echo ""

# 确认工作目录干净（避免丢失未提交变更）
if ! git diff --quiet || ! git diff --cached --quiet; then
    echo "❌ 工作目录有未提交的变更，请先 commit 或 stash。"
    exit 1
fi

# 显示将要回滚的范围
echo "--- 将回滚以下提交 ---"
git log --oneline "${BASELINE_COMMIT}..HEAD"
echo ""

# 列出受影响的文件
echo "--- 受影响的文件 ---"
git diff --stat "${BASELINE_COMMIT}..HEAD"
echo ""

if [ $DRY_RUN = true ]; then
    echo "✅ 试运行完成。运行不带 --dry-run 参数执行实际回滚。"
    exit 0
fi

# 备份当前 data/ 目录（防止数据丢失）
BACKUP_DIR="data/backups/rollback-$(date +%Y%m%d-%H%M%S)"
echo "=== 备份 data/ 到 $BACKUP_DIR ==="
mkdir -p "$BACKUP_DIR"
cp -r data/*.json "$BACKUP_DIR/" 2>/dev/null || true
echo "✅ 数据已备份到 $BACKUP_DIR"
echo ""

# 回滚新增文件（Task 3 新增的路由文件 + Task 3 新增的 server-cron.js）
echo "=== 删除新增文件 ==="
ADDED_FILES=(
    "backend/routes/users.js"
    "backend/routes/whatsapp-ops.js"
    "backend/routes/statistics.js"
    "backend/routes/content.js"
    "server-cron.js"
    "tests/backend/whatsapp/send-text.test.js"
    "tests/backend/api/auth-login.test.js"
)
for f in "${ADDED_FILES[@]}"; do
    if [ -f "$f" ]; then
        rm "$f"
        echo "  删除: $f"
    fi
done
echo ""

# 从基线提交还原修改过的文件
echo "=== 还原修改的文件 ==="
MODIFIED_FILES=(
    "api/notification.js"
    "backend/data-store.js"
    "backend/local-db.js"
    "backend/services/MessageScheduler.js"
    "server.js"
)
for f in "${MODIFIED_FILES[@]}"; do
    git checkout "${BASELINE_COMMIT}" -- "$f"
    echo "  还原: $f"
done
echo ""

# 还原已删除的文件
echo "=== 还原已删除文件 ==="
DELETED_FILES=(
    "api/whatsapp-short.js"
    "api/whatsapp-simple.js"
    "api/whatsapp-simple-api.js"
)
for f in "${DELETED_FILES[@]}"; do
    git checkout "${BASELINE_COMMIT}" -- "$f"
    echo "  还原: $f"
done
echo ""

echo "=== 验证 ==="
echo "当前 server.js 行数: $(wc -l < server.js)"
echo "whatsapp-short.js 存在: $( [ -f api/whatsapp-short.js ] && echo 是 || echo 否)"
echo ""
echo "✅ 回滚完成。请运行 'npm run test:backend' 验证基础功能。"
echo "⚠️  注意：data/ 已备份到 $BACKUP_DIR，生产数据未受影响。"
