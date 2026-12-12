/**
 * 会话历史操作摘要（M0-07）
 *
 * 背景：
 *   会话持久化只保留 role/content/blocks，不保留 tool_calls / tool 消息。
 *   切回旧会话时，模型只看到"用户说了什么、助手回了什么"，不知道上一轮
 *   具体调了哪些工具、成功还是失败，容易重复创建或谎报状态。
 *
 * 方案：
 *   从 assistant 消息的 blocks 中提取真实工具操作（工具名/参数摘要/结果/错误），
 *   生成一条 ≤800 字的结构化摘要，作为历史末尾的"系统生成上下文"注入。
 *   这不是重放 tool 消息，不占大量 token，也不改变现有存储结构。
 */

const MAX_ARGS = 100;
const MAX_ERROR = 80;

function clip(value, max) {
  const s = String(value == null ? '' : value);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function describeOp(block) {
  const tc = (block && block.tc) || {};
  const name = String(tc.name || block.title || '').trim();
  if (!name) return null;
  let result;
  if (tc.error) {
    result = `失败：${clip(tc.error, MAX_ERROR)}`;
  } else if (block.summary) {
    result = clip(block.summary, MAX_ERROR);
  } else if (tc.addedCount != null) {
    result = `添加 ${tc.addedCount} 块积木`;
  } else if (Array.isArray(tc.deleted)) {
    result = `删除 ${tc.deleted.filter(d => d && d.deleted).length} 块积木`;
  } else if (Array.isArray(tc.artifacts) && tc.artifacts.some(a => a && a.type === 'image')) {
    result = '舞台截图';
  } else {
    result = tc.ok === false || block.status === 'error' ? '失败' : '完成';
  }
  return {
    name,
    args: tc.args ? clip(tc.args, MAX_ARGS) : '',
    result
  };
}

/**
 * 提取最近 N 次工具操作。
 * @param {Array} messages UI 侧消息数组（含 blocks）
 * @param {number} limit 最多保留多少条
 * @returns {Array<{name:string,args:string,result:string}>}
 */
export function extractRecentOps(messages, limit = 12) {
  if (!Array.isArray(messages) || !limit) return [];
  const ops = [];
  for (const m of messages) {
    if (!m || m.role !== 'assistant' || !Array.isArray(m.blocks)) continue;
    for (const b of m.blocks) {
      if (!b || b.type !== 'tool') continue;
      const op = describeOp(b);
      if (op) ops.push(op);
    }
  }
  return ops.slice(-limit);
}

/**
 * 生成历史操作摘要文本；没有操作时返回空字符串。
 */
export function buildHistoryOpsSummary(messages, limit = 12) {
  const ops = extractRecentOps(messages, limit);
  if (!ops.length) return '';
  const lines = ops.map((op, i) => {
    const args = op.args ? `，参数 ${op.args}` : '';
    return `${i + 1}. ${op.name}${args} → ${op.result}`;
  });
  return [
    '[历史操作摘要] 以下是本会话最近的真实工具操作（由系统根据执行记录生成，供你恢复上下文）。',
    '不要重复执行已经成功的操作；如需继续，先读取当前项目状态确认。',
    ...lines
  ].join('\n');
}

/**
 * 构造载入 ChatSession 的历史消息：原消息 + 操作摘要（追加在末尾）。
 * 不修改原数组。
 */
export function buildHistoryMessages(messages, limit = 12) {
  const list = Array.isArray(messages) ? messages.slice() : [];
  const summary = buildHistoryOpsSummary(list, limit);
  if (summary) {
    list.push({ role: 'user', content: summary });
  }
  return list;
}
