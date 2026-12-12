import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGE_KEYS,
  stageKeyFromLabel,
  advanceStage,
  splitStreamPieces,
  splitTailMark,
  createStreamState
} from '../src/ui/stageRouter.js';

test('阶段白名单与中文名映射', () => {
  assert.deepEqual(STAGE_KEYS, ['intent', 'understand', 'decompose', 'research', 'refine', 'execute', 'verify', 'fix', 'output']);
  assert.equal(stageKeyFromLabel('分析用户意图'), 'intent');
  assert.equal(stageKeyFromLabel('理解问题'), 'understand');
  assert.equal(stageKeyFromLabel('执行任务'), 'execute');
  assert.equal(stageKeyFromLabel('验证结果'), 'verify');
  assert.equal(stageKeyFromLabel('整理输出'), 'output');
});

test('阶段别名与容错', () => {
  assert.equal(stageKeyFromLabel('查询'), 'research');
  assert.equal(stageKeyFromLabel('规划'), 'refine');
  assert.equal(stageKeyFromLabel('复验'), 'verify');
  assert.equal(stageKeyFromLabel('不是阶段'), null);
  assert.equal(stageKeyFromLabel(''), null);
});

test('阶段只前进，修复后可回到验证', () => {
  assert.equal(advanceStage('research', 'execute'), 'execute');
  assert.equal(advanceStage('execute', 'research'), 'execute');
  assert.equal(advanceStage('fix', 'verify'), 'verify');
  assert.equal(advanceStage(null, 'intent'), 'intent');
  assert.equal(advanceStage('execute', 'unknown'), 'execute');
});

test('流式切分：阶段标记 + 回答标记', () => {
  const state = createStreamState();
  const pieces = splitStreamPieces('[[阶段:理解问题]]先看项目结构[[回答]]你好，已完成。', state, 'intent');
  assert.equal(pieces.length, 2);
  assert.equal(pieces[0].target, 'think');
  assert.equal(pieces[0].stage, 'understand');
  assert.equal(pieces[0].text, '先看项目结构');
  assert.equal(pieces[1].target, 'answer');
  assert.equal(pieces[1].text, '你好，已完成。');
  assert.equal(state.answerMode, true);
});

test('无标记文本按兜底阶段归入思考流', () => {
  const state = createStreamState();
  const pieces = splitStreamPieces('随便说说', state, 'research');
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0].target, 'think');
  assert.equal(pieces[0].stage, 'research');
});

test('非法阶段名原样保留，不吞内容', () => {
  const state = createStreamState();
  const pieces = splitStreamPieces('前文[[随便一个词]]后文', state, 'intent');
  const text = pieces.map(p => p.text).join('');
  assert.ok(text.includes('[[随便一个词]]'));
  assert.ok(text.includes('前文'));
  assert.ok(text.includes('后文'));
});

test('半截标记剥离：等待下一包补齐', () => {
  assert.deepEqual(splitTailMark('abc[[阶段'), { head: 'abc', tail: '[[阶段' });
  assert.deepEqual(splitTailMark('abc【阶段:理解'), { head: 'abc', tail: '【阶段:理解' });
  assert.deepEqual(splitTailMark('完整文本'), { head: '完整文本', tail: '' });
});
