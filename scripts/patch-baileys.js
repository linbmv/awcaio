#!/usr/bin/env node
// 应用 baileys 405 修复补丁（将 Platform.WEB 改为 Platform.MACOS）
import { readFileSync, writeFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const target = join(__dirname, '../node_modules/baileys/lib/Utils/validate-connection.js');

try {
  let content = readFileSync(target, 'utf8');
  if (content.includes('Platform.WEB')) {
    content = content.replace(
      'platform: proto.ClientPayload.UserAgent.Platform.WEB,',
      'platform: proto.ClientPayload.UserAgent.Platform.MACOS,'
    );
    writeFileSync(target, content, 'utf8');
    console.log('[patch] baileys: Platform.WEB → Platform.MACOS');
  } else if (content.includes('Platform.MACOS')) {
    console.log('[patch] baileys: already patched');
  } else {
    console.warn('[patch] baileys: target line not found, skipping');
  }
} catch (err) {
  console.error('[patch] baileys patch failed:', err.message);
  process.exit(1);
}
