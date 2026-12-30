import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AGENT,
  DEFAULT_TYPO,
  TYPO_LIMITS,
  sanitizeAgent,
  sanitizeFlags,
  normalizeTypo,
  sanitizeSessions,
  safeRead,
  STORAGE_KEYS,
  isEmptySession
} from '../src/ui/storage.js';

test('sanitizeAgent：非法输入回退默认值', () => {
  const a = sanitizeAgent(null);
  assert.equal(a.provider, DEFAULT_AGENT.provider);
  assert.equal(a.modelName, DEFAULT_AGENT.modelName);
  assert.equal(a.startPage, DEFAULT_AGENT.startPage);
  assert.equal(DEFAULT_AGENT.startPage, 'newchat');

  const b = sanitizeAgent({ provider: 'unknown', modelName: '', startPage: 'bad' });
  assert.equal(b.provider, DEFAULT_AGENT.provider);
  assert.equal(b.modelName, DEFAULT_AGENT.modelName);
  assert.equal(b.startPage, 'newchat');
});

test('sanitizeAgent：合法值保留', () => {
  const a = sanitizeAgent({
    provider: 'openai',
    baseUrl: 'https://example.com',
    apiKey: 'k',
    modelName: 'gpt-x',
    namingLanguage: 'en',
    startPage: 'home',
    firstMeetDone: true
  });
  assert.equal(a.provider, 'openai');
  assert.equal(a.baseUrl, 'https://example.com');
  assert.equal(a.modelName, 'gpt-x');
  assert.equal(a.namingLanguage, 'en');
  assert.equal(a.startPage, 'home');
  assert.equal(a.firstMeetDone, true);
});

test('sanitizeFlags：默认全开，显式 false 才关闭', () => {
  assert.deepEqual(sanitizeFlags(null), { deepThink: true, smartSearch: true });
  assert.deepEqual(sanitizeFlags({ deepThink: false }), { deepThink: false, smartSearch: true });
});

test('normalizeTypo：越界值夹到范围内', () => {
  const t = normalizeTypo({ fontSize: 999, lineHeight: -1 });
  assert.equal(t.fontSize, TYPO_LIMITS.fontSize.max);
  assert.equal(t.lineHeight, DEFAULT_TYPO.lineHeight);
  const t2 = normalizeTypo({ fontSize: 1, lineHeight: 9 });
  assert.equal(t2.fontSize, TYPO_LIMITS.fontSize.min);
  assert.equal(t2.lineHeight, TYPO_LIMITS.lineHeight.max);
});

test('safeRead：无 localStorage 时返回兜底值', () => {
  const res = safeRead(STORAGE_KEYS.config, { fallback: true });
  assert.deepEqual(res.value, { fallback: true });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'empty');
});

test('sanitizeSessions：过滤脏数据并保留有效会话', () => {
  const list = sanitizeSessions([
    null,
    {},
    { id: 'a', title: '会话 A', messages: [{ role: 'user', content: '你好' }] },
    { id: 'b', title: '会话 B', messages: [] }
  ]);
  assert.ok(Array.isArray(list));
  const ids = list.map(s => s.id);
  assert.ok(ids.includes('a'));
  list.forEach(s => {
    assert.equal(typeof s.id, 'string');
    assert.equal(typeof s.title, 'string');
    assert.ok(Array.isArray(s.messages));
  });
});

test('isEmptySession：空会话判定', () => {
  assert.equal(isEmptySession({ messages: [] }), true);
  assert.equal(isEmptySession({ messages: [{ role: 'user', content: 'hi' }] }), false);
});
