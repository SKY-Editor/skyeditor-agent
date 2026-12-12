/**
 * 纯文本安全工具（无 React 依赖，可被 node 直接加载做验证）。
 *
 * 背景：旧版本 localStorage 里残留的会话数据存在多种历史形态——
 *   · content 可能是 { text } 对象或数组（多段拼接）；
 *   · blocks 可能是对象而非数组，数组元素可能是 null；
 *   · 工具块 tc 可能缺 name/status；
 *   · 会话缺 id、title 为 null。
 * 这些值一旦直接交给 React 渲染（渲染对象 / 访问 null 属性），整棵 React 树抛错，
 * 页面就是白屏。所有对外文本一律先过 toText，所有 blocks 一律先过 safeBlocks。
 */

/** 任意值 → 可渲染的安全字符串 */
export function toText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.map(toText).join('');
  if (typeof v === 'object') {
    // 旧数据里 title/content 可能是本地化对象（{zh:'旧会话'}）或包装对象，
    // 直接 JSON.stringify 会让会话列表显示 {"zh":"旧会话"} 这种毛刺，先取可读字段。
    const direct = ['text', 'content', 'value', 'zh', 'zh-CN', 'zh_CN', 'default', 'label', 'name', 'title', 'summary'];
    for (let i = 0; i < direct.length; i++) {
      const s = v[direct[i]];
      if (typeof s === 'string' && s) return s;
    }
    const strs = Object.keys(v).map(k => v[k]).filter(x => typeof x === 'string' && x);
    if (strs.length === 1) return strs[0];
    try {
      return JSON.stringify(v);
    } catch (e) {
      return '';
    }
  }
  return String(v);
}

/** blocks 防御：过滤 null / 非对象成员，避免 b.type、b.stage 访问直接抛错 */
export function safeBlocks(list) {
  if (!Array.isArray(list)) return [];
  return list.filter(b => b && typeof b === 'object' && !Array.isArray(b));
}

export default { toText, safeBlocks };
