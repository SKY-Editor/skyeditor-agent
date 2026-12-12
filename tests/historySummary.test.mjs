import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractRecentOps,
  buildHistoryOpsSummary,
  buildHistoryMessages
} from '../src/ui/historySummary.js';

const messages = [
  { role: 'user', content: '给小猫加一个跳跃' },
  {
    role: 'assistant',
    content: '已完成',
    blocks: [
      { type: 'reasoning', text: '先读项目' },
      { type: 'tool', tc: { name: 'getTargetScripts', args: '{"targetId":"t1"}', status: 'done', ok: true } },
      { type: 'tool', tc: { name: 'addBlocks', args: '{"targetId":"t1"}', status: 'done', addedCount: 5 }, summary: '添加 5 块积木' },
      { type: 'tool', tc: { name: 'captureStage', status: 'done', artifacts: [{ type: 'image' }] } },
      { type: 'tool', tc: { name: 'setBlockField', args: '{"blockId":"b1"}', status: 'error', error: '字段 y 不存在' } }
    ]
  },
  { role: 'user', content: '继续' }
];

test('只提取 assistant 的 tool blocks', () => {
  const ops = extractRecentOps(messages);
  assert.equal(ops.length, 4);
  assert.equal(ops[0].name, 'getTargetScripts');
  assert.match(ops[1].result, /添加 5 块/);
  assert.match(ops[2].result, /截图/);
  assert.match(ops[3].result, /失败/);
});

test('limit 只保留最近 N 条', () => {
  const ops = extractRecentOps(messages, 2);
  assert.equal(ops.length, 2);
  assert.equal(ops[0].name, 'captureStage');
});

test('摘要含工具名、结果与防重复提示', () => {
  const text = buildHistoryOpsSummary(messages);
  assert.ok(text.includes('[历史操作摘要]'));
  assert.ok(text.includes('不要重复执行'));
  assert.ok(text.includes('addBlocks'));
  assert.ok(text.includes('失败'));
  assert.ok(text.length < 1200);
});

test('无操作时返回空字符串', () => {
  assert.equal(buildHistoryOpsSummary([{ role: 'user', content: '你好' }]), '');
  assert.equal(buildHistoryOpsSummary([]), '');
  assert.equal(buildHistoryOpsSummary(null), '');
});

test('追加摘要且不修改原数组', () => {
  const before = messages.length;
  const history = buildHistoryMessages(messages, 5);
  assert.equal(history.length, before + 1);
  assert.equal(history[history.length - 1].role, 'user');
  assert.ok(history[history.length - 1].content.includes('[历史操作摘要]'));
  assert.equal(messages.length, before);
});
