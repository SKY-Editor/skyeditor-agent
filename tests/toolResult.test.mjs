import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatToolResultForModel,
  normalizeToolResult,
  isImageDataUrl,
  utf8Bytes
} from '../src/tools/toolResult.js';

test('小对象（≤4KB）原样返回', () => {
  const raw = { ok: true, scripts: 3, name: '小猫' };
  const out = formatToolResultForModel(raw);
  assert.equal(out.level, 'small');
  assert.equal(out.content, JSON.stringify(raw));
  assert.equal(out.artifacts.length, 0);
});

test('中对象（4–32KB）转结构摘要，不产生半截 JSON', () => {
  const raw = {
    ok: true,
    scripts: Array.from({ length: 120 }, (_, i) => ({
      id: `s${i}`,
      root: 'event_whenflagclicked',
      blockCount: 12
    }))
  };
  const bytes = utf8Bytes(JSON.stringify(raw));
  assert.ok(bytes > 4096 && bytes < 32768, `构造体积应在 4–32KB，实际 ${bytes}`);
  const out = formatToolResultForModel(raw);
  assert.equal(out.level, 'medium');
  assert.ok(out.content.includes('[工具结果已压缩]'));
  assert.ok(out.content.includes('共 120 项'));
  assert.ok(!out.content.trim().endsWith('…'));
});

test('大对象（>32KB）转更严格摘要', () => {
  const raw = {
    ok: true,
    items: Array.from({ length: 500 }, (_, i) => ({ id: `i${i}`, text: 'x'.repeat(80) }))
  };
  assert.ok(utf8Bytes(JSON.stringify(raw)) > 32768);
  const out = formatToolResultForModel(raw);
  assert.equal(out.level, 'large');
  assert.ok(out.content.includes('共 500 项'));
});

test('图片 dataURL 转 artifact，正文不含 base64', () => {
  const dataUrl = 'data:image/png;base64,' + 'A'.repeat(5000);
  assert.equal(isImageDataUrl(dataUrl), true);
  const out = formatToolResultForModel(dataUrl);
  assert.equal(out.level, 'image');
  assert.equal(out.artifacts.length, 1);
  assert.equal(out.artifacts[0].type, 'image');
  assert.equal(out.artifacts[0].mime, 'image/png');
  assert.ok(!out.content.includes('AAAA'));
});

test('普通字符串按字节分级', () => {
  assert.equal(formatToolResultForModel('hello').level, 'small');
  assert.equal(formatToolResultForModel('y'.repeat(50000)).level, 'large');
});

test('normalizeToolResult 兼容旧结构', () => {
  const n1 = normalizeToolResult({ ok: true, added: [1, 2] });
  assert.equal(n1.ok, true);
  assert.deepEqual(n1.data, { ok: true, added: [1, 2] });
  const n2 = normalizeToolResult('plain');
  assert.equal(n2.data, 'plain');
  const n3 = normalizeToolResult({ ok: false, error: 'x' });
  assert.equal(n3.ok, false);
});
