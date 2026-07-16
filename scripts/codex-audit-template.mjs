import { spawn } from 'node:child_process';
import path from 'node:path';

const PROJECT_DIR = process.cwd();
const BRIDGE_PATH = path.join(
  process.env.HOME || process.env.USERPROFILE || '/root',
  '.claude',
  'skills',
  'collaborating-with-codex',
  'scripts',
  'codex_bridge.py'
);

const argv = process.argv.slice(2);
const forceNewSession = argv.includes('--new-session');
const returnAllMessages = argv.includes('--return-all-messages');

const prompt = [
  '对当前仓库执行只读架构审查，重点覆盖：',
  '1) 同一业务规则在多路径实现导致的不一致',
  '2) 冗余/历史残留/疑似垃圾代码',
  '3) 重复调用与重复工作流',
  '4) 各自为政的模块边界问题',
  '',
  '优先审查域：',
  '- 消息渲染与模板替换（YEAR/READING/SAINT）',
  '- 打卡与统计（days/isRead/unreadDays/frozen）',
  '- 审核更正与状态重算链路',
  '',
  '输出要求：',
  '- 使用简体中文',
  '- 按 Critical/Major/Minor 分级',
  '- 每条问题给出具体文件路径与函数/行号证据',
  '- 给出可执行的统一方案：单一渲染出口、单一统计出口、单一状态写入出口',
  '- 严禁修改代码，仅输出审查报告'
].join('\n');

function run() {
  const args = [
    BRIDGE_PATH,
    '--cd', PROJECT_DIR,
    '--sandbox', 'read-only',
    '--PROMPT', prompt
  ];

  const sessionId = process.env.CODEX_SESSION_ID;
  if (!forceNewSession && sessionId) {
    args.push('--SESSION_ID', sessionId);
  }

  if (returnAllMessages) {
    args.push('--return-all-messages');
  }

  const child = spawn('python', args, {
    cwd: PROJECT_DIR,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stdout = '';
  let stderr = '';

  child.stdout.on('data', (buf) => {
    const text = buf.toString();
    stdout += text;
    process.stdout.write(text);
  });

  child.stderr.on('data', (buf) => {
    const text = buf.toString();
    stderr += text;
    process.stderr.write(text);
  });

  child.on('close', (code) => {
    if (code !== 0) {
      process.exit(code || 1);
    }

    try {
      const result = JSON.parse(stdout);
      if (result?.SESSION_ID) {
        process.stderr.write(`\n[Codex Session] ${result.SESSION_ID}\n`);
        process.stderr.write('提示：下次可复用该 SESSION_ID 续跑。\n');
      }
      if (result?.success === false) {
        process.stderr.write(`\n[Codex Error] ${result?.error || 'unknown'}\n`);
        process.exit(1);
      }
    } catch {
      if (stderr.trim()) {
        process.exit(1);
      }
    }
  });
}

run();
