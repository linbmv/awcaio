#!/usr/bin/env node
// Baileys 运行时补丁（npm postinstall 自动执行）
// 1. Platform.WEB → Platform.MACOS（修复 405 断连）
// 2. makeMutex Promise 链泄漏（PR #2151 未完整合入 rc.9）
// 3. peerSessionsCache 加 maxKeys（PR #2366 未合入 rc.9）
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const baileys = (rel) => join(__dirname, '../node_modules/baileys/lib', rel);

let patchCount = 0;

function patch(file, label, test, find, replace) {
  if (!existsSync(file)) {
    console.warn(`[patch] ${label}: 文件不存在，跳过`);
    return;
  }
  let content = readFileSync(file, 'utf8');
  if (content.includes(replace) || (test && !content.includes(test))) {
    console.log(`[patch] ${label}: 已补丁或不适用，跳过`);
    return;
  }
  content = content.replace(find, replace);
  writeFileSync(file, content, 'utf8');
  console.log(`[patch] ${label}: 已应用`);
  patchCount++;
}

// --- 补丁 1: Platform.WEB → Platform.MACOS ---
patch(
  baileys('Utils/validate-connection.js'),
  'Platform.WEB → MACOS',
  'Platform.WEB',
  'platform: proto.ClientPayload.UserAgent.Platform.WEB,',
  'platform: proto.ClientPayload.UserAgent.Platform.MACOS,'
);

// --- 补丁 2: makeMutex Promise 链泄漏 ---
// 原实现: task = (async () => { await task; ... })()
// 每次调用创建新 Promise 链接前一个，链条永不断裂导致 GC 无法回收
// 修复: 执行完成后断开链条引用
patch(
  baileys('Utils/make-mutex.js'),
  'makeMutex Promise 链泄漏修复',
  'let task = Promise.resolve()',
  `export const makeMutex = () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let task = Promise.resolve();
    let taskTimeout;
    return {
        mutex(code) {
            task = (async () => {
                // wait for the previous task to complete
                // if there is an error, we swallow so as to not block the queue
                try {
                    await task;
                }
                catch { }
                try {
                    // execute the current task
                    const result = await code();
                    return result;
                }
                finally {
                    clearTimeout(taskTimeout);
                }
            })();
            // we replace the existing task, appending the new piece of execution to it
            // so the next task will have to wait for this one to finish
            return task;
        }
    };
};`,
  `export const makeMutex = () => {
    let task = Promise.resolve();
    let taskTimeout;
    return {
        mutex(code) {
            // 修复: 断开前一个 Promise 的引用，防止链式泄漏（PR #2151）
            const prev = task;
            task = (async () => {
                try { await prev; } catch { }
                try {
                    const result = await code();
                    return result;
                } finally {
                    clearTimeout(taskTimeout);
                }
            })();
            return task;
        }
    };
};`
);

// --- 补丁 3: peerSessionsCache 加 maxKeys ---
// messages-send.js 中 peerSessionsCache 没有 max 限制，且不可通过 config 注入
patch(
  baileys('Socket/messages-send.js'),
  'peerSessionsCache 加 maxKeys 限制',
  'const peerSessionsCache = new NodeCache({',
  `const peerSessionsCache = new NodeCache({
        stdTTL: DEFAULT_CACHE_TTLS.USER_DEVICES,
        useClones: false
    });`,
  `const peerSessionsCache = new NodeCache({
        stdTTL: DEFAULT_CACHE_TTLS.USER_DEVICES,
        useClones: false,
        maxKeys: 1000
    });`
);

// Baileys rc13 将 peerSessionsCache 替换为可注入的 userDevicesCache；
// 默认 fallback 仍需设置上限，避免长期运行时设备键无限增长。
patch(
  baileys('Socket/messages-send.js'),
  'userDevicesCache 加 maxKeys 限制',
  'const userDevicesCache = config.userDevicesCache ||',
  `const userDevicesCache = config.userDevicesCache ||
        new NodeCache({
            stdTTL: DEFAULT_CACHE_TTLS.USER_DEVICES, // 5 minutes
            useClones: false
        });`,
  `const userDevicesCache = config.userDevicesCache ||
        new NodeCache({
            stdTTL: DEFAULT_CACHE_TTLS.USER_DEVICES, // 5 minutes
            useClones: false,
            maxKeys: 1000
        });`
);

console.log(`[patch] 完成，共应用 ${patchCount} 个补丁`);
