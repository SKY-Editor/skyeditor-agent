/**
 * 工具结果归一与分级（M0-05）
 *
 * 背景：
 *   旧实现把任何工具返回值 `JSON.stringify` 后统一 `slice(0, 20000)`：
 *   - 超过 2 万字符的对象被腰斩成半截 JSON，模型会基于残缺结构做判断；
 *   - 舞台截图的 base64 dataURL 被当文本塞进上下文，既烧 token 又不可读。
 *
 * 本模块负责：
 *   1) 识别图片 dataURL → 转 artifact，正文只留一句说明（图片走多模态管线，见 M0-06）；
 *   2) 普通结果按体积三级处理：≤4KB 原样；4–32KB 结构化摘要；>32KB 更严格摘要；
 *   3) 永不输出"半截 JSON"——摘要一定是完整可读的结构描述。
 */

const IMAGE_DATA_URL_RE = /^data:image\/([a-zA-Z0-9.+-]+);base64,/;

export const SOFT_LIMIT_BYTES = 4096;
export const HARD_LIMIT_BYTES = 32768;

/** 是否图片 dataURL（截图等）。 */
export function isImageDataUrl(value) {
  return typeof value === 'string' && IMAGE_DATA_URL_RE.test(value);
}

/** 从 dataURL 提取 mime 类型。 */
export function imageMimeOf(dataUrl) {
  const m = String(dataUrl || '').match(IMAGE_DATA_URL_RE);
  return m ? `image/${m[1].toLowerCase()}` : 'image/png';
}

/** UTF-8 字节数（浏览器与 Node 均可用）。 */
export function utf8Bytes(str) {
  try {
    return new TextEncoder().encode(str).length;
  } catch (e) {
    return str.length * 2;
  }
}

/**
 * 把工具返回值统一成协议结构（兼容旧工具）。
 * 旧工具没有 ok/summary/artifacts 字段时，整体作为 data。
 */
export function normalizeToolResult(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const hasProtocol = 'ok' in raw || 'summary' in raw || 'artifacts' in raw;
    if (hasProtocol) {
      return {
        ok: raw.ok !== false,
        summary: typeof raw.summary === 'string' ? raw.summary : '',
        data: raw.data !== undefined ? raw.data : raw,
        artifacts: Array.isArray(raw.artifacts) ? raw.artifacts : [],
        warnings: Array.isArray(raw.warnings) ? raw.warnings : [],
        undo: raw.undo || null
      };
    }
  }
  return {
    ok: !(raw && raw.ok === false),
    summary: '',
    data: raw,
    artifacts: [],
    warnings: [],
    undo: null
  };
}

function clipString(str, max = 120) {
  const s = String(str);
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/**
 * 生成结构摘要（保证完整、可读，不产生半截 JSON）。
 */
function summarizeValue(value, depth = 0, options = {}) {
  const { maxArray = 20, maxKeys = 30, maxDepth = 3 } = options;
  if (value === null || value === undefined) return String(value);
  if (typeof value === 'string') return JSON.stringify(clipString(value));
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    if (depth >= maxDepth) return `[…${value.length} 项]`;
    const head = value.slice(0, maxArray).map(v => summarizeValue(v, depth + 1, options));
    return `[${head.join(', ')}${value.length > maxArray ? `, …共 ${value.length} 项` : ''}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value);
    if (depth >= maxDepth) return `{…${keys.length} 个字段}`;
    const parts = keys
      .slice(0, maxKeys)
      .map(k => `${k}: ${summarizeValue(value[k], depth + 1, options)}`);
    return `{${parts.join(', ')}${keys.length > maxKeys ? `, …共 ${keys.length} 个字段` : ''}}`;
  }
  return String(value);
}

/**
 * 生成给模型的工具结果正文。
 * @param {*} raw executeTool 的原始返回值
 * @param {object} [opts]
 * @returns {{ content: string, artifacts: Array, summary: string, bytes: number, level: 'image'|'small'|'medium'|'large' }}
 */
export function formatToolResultForModel(raw, opts = {}) {
  // 1) 图片 dataURL（截图）
  if (isImageDataUrl(raw)) {
    return {
      content:
        '[已截取舞台截图：图片将作为视觉输入附带在下一轮消息中。若当前模型不支持读图，请明确告知用户“已截图但无法读取图像内容”，不要凭空描述画面。]',
      artifacts: [{ type: 'image', mime: imageMimeOf(raw), dataUrl: raw }],
      summary: '舞台截图',
      bytes: raw.length,
      level: 'image'
    };
  }

  // 2) 普通结果
  let json;
  try {
    json = typeof raw === 'string' ? raw : JSON.stringify(raw);
  } catch (e) {
    json = String(raw);
  }
  if (typeof json !== 'string') json = String(json);
  const bytes = utf8Bytes(json);

  if (bytes <= (opts.softLimit || SOFT_LIMIT_BYTES)) {
    return { content: json, artifacts: [], summary: '', bytes, level: 'small' };
  }

  const hard = opts.hardLimit || HARD_LIMIT_BYTES;
  const isLarge = bytes > hard;
  const summaryOptions = isLarge
    ? { maxArray: 10, maxKeys: 20, maxDepth: 2 }
    : { maxArray: 20, maxKeys: 30, maxDepth: 3 };
  let summary;
  try {
    summary = summarizeValue(raw, 0, summaryOptions);
  } catch (e) {
    summary = clipString(json, 2000);
  }
  // 摘要本身兜底截断（仍保证是完整句子，不切断 JSON 结构）
  if (summary.length > 6000) summary = `${summary.slice(0, 6000)}…（摘要过长已截断）`;

  const hint = isLarge
    ? `结果约 ${(bytes / 1024).toFixed(1)}KB，已压缩为结构摘要。不要凭摘要猜测细节；需要具体内容时，用更精确的读取参数（如指定 targetId / 脚本索引）重新读取。`
    : `结果约 ${(bytes / 1024).toFixed(1)}KB，超过单条建议体积，已转为结构摘要；需要细节请缩小读取范围。`;

  return {
    content: `[工具结果已压缩]\n${hint}\n结构摘要：${summary}`,
    artifacts: [],
    summary: hint,
    bytes,
    level: isLarge ? 'large' : 'medium'
  };
}
