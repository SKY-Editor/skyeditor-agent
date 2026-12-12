#!/usr/bin/env node
/**
 * M0-02 构建同步脚本
 *
 * 目的：把 `skyeditor-agent/dist/skyeditor-agent.js` 同步到宿主
 * `scratch-gui/static/skyeditor-agent.js`，并输出可核对的构建摘要，
 * 消除"改完代码忘记拷贝 → 改了不生效"的问题。
 *
 * 三份产物归一策略：
 *   - 源：本仓库 dist/（webpack 输出，唯一可信源）
 *   - 目标：scratch-gui/static/（宿主 server.js 托管）
 *   - 旧 build/skyeditor-agent.js 不再维护，脚本会提示其存在但不主动删除
 *
 * 用法：
 *   npm run build:sync        # 先 webpack 构建，再同步
 *   node scripts/sync-build.mjs --no-build   # 跳过构建，仅同步现有 dist
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const SRC_DIR = path.join(root, 'dist');
const SRC_FILE = path.join(SRC_DIR, 'skyeditor-agent.js');
const SRC_LICENSE = path.join(SRC_DIR, 'skyeditor-agent.js.LICENSE.txt');

const HOST_STATIC_DIR = path.resolve(root, '..', 'scratch-gui', 'static');
const DST_FILE = path.join(HOST_STATIC_DIR, 'skyeditor-agent.js');
const DST_LICENSE = path.join(HOST_STATIC_DIR, 'skyeditor-agent.js.LICENSE.txt');

const LEGACY_BUILD_FILE = path.resolve(root, '..', 'build', 'skyeditor-agent.js');

function fail(message) {
  console.error(`[build:sync] 失败：${message}`);
  process.exit(1);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function main() {
  if (!fs.existsSync(SRC_FILE)) {
    fail(`找不到源文件 ${SRC_FILE}，请先运行 npm run build`);
  }
  if (!fs.existsSync(HOST_STATIC_DIR)) {
    fail(`找不到宿主静态目录 ${HOST_STATIC_DIR}，请确认 scratch-gui 与 skyeditor-agent 同级`);
  }

  const srcBuf = fs.readFileSync(SRC_FILE);
  const srcHash = sha256(srcBuf);

  // 复制前先记录旧目标（用于报告"是否有变化"）
  let beforeHash = null;
  let beforeSize = 0;
  if (fs.existsSync(DST_FILE)) {
    const beforeBuf = fs.readFileSync(DST_FILE);
    beforeHash = sha256(beforeBuf);
    beforeSize = beforeBuf.length;
  }

  fs.copyFileSync(SRC_FILE, DST_FILE);
  if (fs.existsSync(SRC_LICENSE)) {
    fs.copyFileSync(SRC_LICENSE, DST_LICENSE);
  }

  const dstBuf = fs.readFileSync(DST_FILE);
  const dstHash = sha256(dstBuf);
  if (dstHash !== srcHash) {
    fail(`复制后校验不一致：源 ${srcHash.slice(0, 12)}… / 目标 ${dstHash.slice(0, 12)}…`);
  }

  const st = fs.statSync(DST_FILE);
  const buildId = `${st.size}-${Math.floor(st.mtimeMs)}`;
  const changed = beforeHash !== dstHash;

  console.log('[build:sync] 源      : dist/skyeditor-agent.js');
  console.log(`[build:sync] 大小    : ${formatSize(st.size)}（${st.size} B）`);
  console.log(`[build:sync] sha256  : ${dstHash.slice(0, 16)}…`);
  console.log('[build:sync] 目标    : ../scratch-gui/static/skyeditor-agent.js');
  console.log(`[build:sync] 校验    : OK（源与目标 hash 一致）`);
  console.log(`[build:sync] buildId : ${buildId}`);
  console.log(
    changed
      ? `[build:sync] 结果    : 已更新（旧 ${formatSize(beforeSize)} → 新 ${formatSize(st.size)}）`
      : '[build:sync] 结果    : 内容未变化（已重新拷贝，mtime 已刷新）'
  );

  if (fs.existsSync(LEGACY_BUILD_FILE)) {
    console.log('[build:sync] 提示    : 检测到旧产物 build/skyeditor-agent.js，已不再维护；确认无误后可归档删除');
  }
}

main();
