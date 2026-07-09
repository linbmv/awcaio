# 一劳永逸的 GitHub 认证配置方案

## 🎯 **目标：配置一次，永久有效**

---

## ⭐ **推荐方案：SSH 密钥（最彻底）**

### 优势
- ✅ 配置一次，永久有效
- ✅ 无需密码
- ✅ 自动推送，无需任何交互
- ✅ 最安全

### 步骤

#### 1. 生成 SSH 密钥（如果没有）

```bash
# 检查是否已有密钥
ls -la ~/.ssh/id_*.pub

# 如果没有，生成新密钥（替换邮箱）
ssh-keygen -t ed25519 -C "your.email@example.com" -f ~/.ssh/id_ed25519 -N ""
```

#### 2. 添加密钥到 SSH Agent

```bash
# 启动 SSH agent
eval "$(ssh-agent -s)"

# 添加密钥
ssh-add ~/.ssh/id_ed25519

# 查看公钥（下一步需要）
cat ~/.ssh/id_ed25519.pub
```

#### 3. 添加公钥到 GitHub

**方式 A：使用 GitHub CLI（推荐）**
```bash
# 先完成网页登录（一次性）
# 访问：https://github.com/login/device
# 输入验证码：3DBD-3423

# 然后用 CLI 添加 SSH 密钥
gh ssh-key add ~/.ssh/id_ed25519.pub --title "$(hostname)"
```

**方式 B：手动添加**
1. 复制公钥：`cat ~/.ssh/id_ed25519.pub`
2. 访问：https://github.com/settings/keys
3. 点击 "New SSH key"
4. 粘贴公钥并保存

#### 4. 切换所有仓库到 SSH

```bash
# 切换当前仓库
cd /root/distrobox/ai-env/github/awcaio
git remote set-url origin git@github.com:linbmv/awcaio.git

# 验证
git remote -v

# 测试连接
ssh -T git@github.com
```

#### 5. 配置自动启动 SSH Agent（可选）

```bash
# 添加到 ~/.bashrc
cat >> ~/.bashrc << 'EOF'

# SSH Agent 自动启动
if [ -z "$SSH_AUTH_SOCK" ]; then
  eval "$(ssh-agent -s)" > /dev/null 2>&1
  ssh-add ~/.ssh/id_ed25519 2>/dev/null
fi
EOF

# 生效
source ~/.bashrc
```

---

## 🔄 **备选方案：Git Credential Helper + Personal Access Token**

### 优势
- ✅ 配置一次，凭证永久存储
- ✅ 适合 HTTPS 仓库
- ✅ 可以设置过期时间

### 步骤

#### 1. 配置 Git Credential Helper

```bash
# 永久存储凭证（明文存储在 ~/.git-credentials）
git config --global credential.helper store

# 或使用加密存储（需要 libsecret）
# git config --global credential.helper libsecret
```

#### 2. 创建 Personal Access Token

1. 访问：https://github.com/settings/tokens/new
2. 选择权限：
   - ✅ `repo`（完整仓库访问）
   - ✅ `workflow`（如果需要操作 Actions）
3. 设置过期时间（建议：无过期或 1 年）
4. 生成并**保存** Token（只显示一次）

#### 3. 使用 Token 推送（首次）

```bash
cd /root/distrobox/ai-env/github/awcaio

# 首次推送时，Git 会要求输入凭证
# Username: 你的 GitHub 用户名
# Password: 粘贴刚才生成的 Token

git push -u origin feature/whatsapp-unlink-codex-optimized
```

**首次输入后，凭证会永久存储**，以后推送不再需要输入。

---

## 🚀 **推荐的完整配置流程（SSH）**

```bash
# 1. 生成 SSH 密钥
ssh-keygen -t ed25519 -C "your.email@example.com" -f ~/.ssh/id_ed25519 -N ""

# 2. 启动 SSH agent 并添加密钥
eval "$(ssh-agent -s)"
ssh-add ~/.ssh/id_ed25519

# 3. 显示公钥（复制到 GitHub）
echo "=== 复制以下公钥到 GitHub ==="
cat ~/.ssh/id_ed25519.pub
echo "=== 访问：https://github.com/settings/keys ==="

# 4. 等待你添加公钥到 GitHub...
read -p "按 Enter 继续（添加公钥后）..."

# 5. 测试 SSH 连接
ssh -T git@github.com

# 6. 切换仓库到 SSH
cd /root/distrobox/ai-env/github/awcaio
git remote set-url origin git@github.com:linbmv/awcaio.git

# 7. 推送（无需密码）
git push -u origin feature/whatsapp-unlink-codex-optimized

echo "✅ 配置完成！以后推送不再需要任何认证！"
```

---

## 📝 **全局 Git 配置（可选但推荐）**

```bash
# 设置默认使用 SSH
git config --global url."git@github.com:".insteadOf "https://github.com/"

# 这样即使仓库是 HTTPS 地址，也会自动转为 SSH
```

---

## 🔧 **自动化脚本（一键配置）**

<function_calls>
<invoke name="Write">
<parameter name="content">#!/bin/bash
# GitHub SSH 一键配置脚本

set -e

echo "🚀 开始配置 GitHub SSH 认证..."
echo ""

# 1. 检查是否已有 SSH 密钥
if [ -f ~/.ssh/id_ed25519 ]; then
    echo "✅ 已存在 SSH 密钥"
else
    echo "⚙️  生成 SSH 密钥..."
    read -p "请输入你的 GitHub 邮箱: " email
    ssh-keygen -t ed25519 -C "$email" -f ~/.ssh/id_ed25519 -N ""
    echo "✅ SSH 密钥已生成"
fi
echo ""

# 2. 启动 SSH agent
echo "⚙️  启动 SSH agent..."
eval "$(ssh-agent -s)"
ssh-add ~/.ssh/id_ed25519
echo "✅ SSH agent 已配置"
echo ""

# 3. 显示公钥
echo "📋 请复制以下 SSH 公钥："
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
cat ~/.ssh/id_ed25519.pub
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo ""
echo "👉 访问: https://github.com/settings/keys"
echo "👉 点击 'New SSH key'"
echo "👉 粘贴上面的公钥并保存"
echo ""
read -p "添加完成后按 Enter 继续..."

# 4. 测试 SSH 连接
echo ""
echo "⚙️  测试 SSH 连接..."
if ssh -T git@github.com 2>&1 | grep -q "successfully authenticated"; then
    echo "✅ SSH 连接测试成功"
else
    echo "⚠️  SSH 连接测试失败，但可能正常（GitHub 拒绝 shell 访问是预期行为）"
fi
echo ""

# 5. 切换仓库到 SSH
if [ -d .git ]; then
    echo "⚙️  切换当前仓库到 SSH..."
    current_url=$(git remote get-url origin)
    if [[ $current_url == https://github.com/* ]]; then
        new_url=$(echo $current_url | sed 's#https://github.com/#git@github.com:#')
        git remote set-url origin "$new_url"
        echo "✅ 仓库已切换到 SSH: $new_url"
    else
        echo "ℹ️  仓库已经是 SSH 地址"
    fi
else
    echo "ℹ️  当前目录不是 Git 仓库，跳过切换"
fi
echo ""

# 6. 配置 SSH agent 自动启动
if ! grep -q "ssh-agent -s" ~/.bashrc; then
    echo "⚙️  配置 SSH agent 自动启动..."
    cat >> ~/.bashrc << 'EOF'

# SSH Agent 自动启动
if [ -z "$SSH_AUTH_SOCK" ]; then
  eval "$(ssh-agent -s)" > /dev/null 2>&1
  ssh-add ~/.ssh/id_ed25519 2>/dev/null
fi
EOF
    echo "✅ SSH agent 自动启动已配置"
else
    echo "ℹ️  SSH agent 自动启动已配置"
fi
echo ""

echo "🎉 配置完成！"
echo ""
echo "📝 使用方法："
echo "   git push    # 无需密码，自动推送"
echo ""
echo "💡 提示："
echo "   - 以后所有 Git 操作都无需密码"
echo "   - 重启终端后 SSH agent 会自动启动"
echo ""
