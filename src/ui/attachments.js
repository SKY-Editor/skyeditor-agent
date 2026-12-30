/**
 * ★ 输入栏附件：真实文件选择 → 读取 → 进入当前对话并被模型感知。
 *
 * 三类处理：
 *   1) 文本/代码/配置类：读取真实文本内容，随用户消息一并进入请求上下文（模型可直接读到文件内容）；
 *   2) 图片类：读取 base64 dataURL —— 支持视觉输入的模型以 image_url 内容块发送（模型真的看到图），
 *      不支持视觉的模型则在文本上下文中显式声明该图片已上传但无法直读，避免模型凭空编造图片内容；
 *   3) 其它二进制：只登记文件名/大小/类型（不读内容），同样进入上下文声明，提示模型让用户改用文本。
 *
 * 该模块只依赖浏览器 File / FileReader，不依赖 React。
 */

const TEXT_EXTS = [
  'txt', 'md', 'markdown', 'json', 'jsonc', 'js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx',
  'css', 'scss', 'less', 'html', 'htm', 'xml', 'yml', 'yaml', 'toml', 'ini', 'conf', 'cfg', 'env',
  'py', 'java', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'php', 'rb', 'kt', 'swift', 'lua', 'r',
  'sh', 'bash', 'zsh', 'bat', 'cmd', 'ps1', 'sql', 'csv', 'tsv', 'log', 'svg', 'gitignore', 'props'
];
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico', 'avif', 'svg'];
// 支持视觉输入的模型（按模型名子串判定）：命中则图片以 image_url 内容块真实送进模型
const VISION_HINTS = ['gpt-4o', 'gpt-4.1', 'gpt-5', 'glm-4v', 'glm-4.5v', 'vision', 'claude', 'gemini', 'qwen-vl', 'qwen2-vl'];

export const MAX_TEXT_BYTES = 200 * 1024;      // 单个文本附件读取上限
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 单个图片附件上限
export const MAX_FILES = 6;

export function extOf(name) {
  const s = String(name || '');
  const i = s.lastIndexOf('.');
  return i >= 0 ? s.slice(i + 1).toLowerCase() : '';
}

export function isTextFile(file) {
  const ext = extOf(file && file.name);
  if (TEXT_EXTS.indexOf(ext) >= 0) return true;
  const mime = String((file && file.type) || '');
  return mime.startsWith('text/') || mime === 'application/json';
}

export function isImageFile(file) {
  const mime = String((file && file.type) || '');
  if (mime.startsWith('image/')) return true;
  return IMAGE_EXTS.indexOf(extOf(file && file.name)) >= 0;
}

export function supportsVision(modelName) {
  const m = String(modelName || '').toLowerCase();
  if (!m) return false;
  return VISION_HINTS.some(h => m.indexOf(h) >= 0);
}

export function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function readAsText(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(fr.error || new Error('读取文件失败'));
    fr.readAsText(file);
  });
}

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result || ''));
    fr.onerror = () => reject(fr.error || new Error('读取文件失败'));
    fr.readAsDataURL(file);
  });
}

/**
 * 读取一个本地 File 为附件对象。
 * 返回 { id, name, size, sizeText, kind: 'text'|'image'|'binary', mime, preview?, text?, dataUrl?, error? }
 */
export async function readAttachment(file) {
  const name = file.name || '未命名文件';
  const size = Number(file.size) || 0;
  const mime = file.type || '';
  const base = {
    id: `att-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name,
    size,
    sizeText: formatSize(size),
    mime
  };
  try {
    if (isImageFile(file)) {
      if (size > MAX_IMAGE_BYTES) {
        return { ...base, kind: 'binary', error: `图片超过 ${formatSize(MAX_IMAGE_BYTES)}，未读取内容` };
      }
      const dataUrl = await readAsDataUrl(file);
      return { ...base, kind: 'image', dataUrl, preview: dataUrl };
    }
    if (isTextFile(file)) {
      if (size > MAX_TEXT_BYTES) {
        const head = await readAsText(file.slice(0, MAX_TEXT_BYTES));
        return { ...base, kind: 'text', text: head, truncated: true };
      }
      const text = await readAsText(file);
      return { ...base, kind: 'text', text };
    }
    return { ...base, kind: 'binary' };
  } catch (e) {
    return { ...base, kind: 'binary', error: `读取失败：${e && e.message ? e.message : e}` };
  }
}

/**
 * 组装本轮真正发给模型的内容。
 * @param {string} text 用户输入文本
 * @param {Array} attachments 附件列表
 * @param {boolean} vision 当前模型是否支持视觉输入
 * @returns {string|Array} 纯文本，或 OpenAI 多模态内容块数组
 */
export function composeUserContent(text, attachments, vision) {
  const list = Array.isArray(attachments) ? attachments.filter(a => a && a.name) : [];
  const plain = String(text || '');
  if (list.length === 0) return plain;

  const chunks = [];
  const images = [];
  list.forEach((a, i) => {
    const head = `【附件${i + 1}：${a.name}（${a.sizeText || formatSize(a.size)}）】`;
    if (a.kind === 'text' && typeof a.text === 'string') {
      chunks.push(`${head}\n\`\`\`\n${a.text}${a.truncated ? '\n…（内容过长，仅读取前 200KB）' : ''}\n\`\`\``);
    } else if (a.kind === 'image') {
      images.push(a);
      chunks.push(`${head}\n[用户上传了一张图片${vision ? '，已随本条消息附上图像内容' : '。当前模型不支持直接读取图像，请勿编造图片内容，如需细节请让用户用文字描述'}]`);
    } else {
      chunks.push(`${head}\n[二进制/未支持预览的文件，仅登记文件信息${a.error ? `，${a.error}` : ''}。如需分析内容，请让用户复制文本或另存为文本格式]`);
    }
  });

  const body = [plain, chunks.join('\n\n')].filter(Boolean).join('\n\n');
  if (!vision || images.length === 0) return body;

  const parts = [{ type: 'text', text: body || '（用户未输入文字，仅上传了附件）' }];
  images.forEach(a => {
    const url = a.dataUrl || a.preview;
    if (url) parts.push({ type: 'image_url', image_url: { url } });
  });
  return parts;
}

export default {
  readAttachment, composeUserContent, supportsVision, formatSize,
  isTextFile, isImageFile, extOf, MAX_FILES, MAX_TEXT_BYTES, MAX_IMAGE_BYTES
};
