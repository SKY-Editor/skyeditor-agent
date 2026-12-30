/**
 * 功能卡片（skycard）Markdown 扩展语法解析（纯函数，无 React 依赖）
 * ---------------------------------------------------------------------------
 * R21 起 AI 只输出「卡片 ID + 要显示的功能 ID」，卡片样式 / 布局 / 文案 / 控件
 * 完全由编辑器前端注册表决定：
 *
 *   ```skycard
 *   {"cardId": "feature-card", "features": ["settings.theme.accent"]}
 *   ```
 *
 * 解析规则：
 *   - 一条回答里可以出现任意多个 skycard 代码块（也兼容 ```sky-card）；
 *   - 新协议只保留 cardId 与 features，AI 多写的 title/label/options/style 等字段一律丢弃；
 *   - 旧版 {title, description, items:[...]} 仍可解析并标记为 legacy，用于历史会话兼容；
 *   - 流式输出中尚未闭合的 skycard 块标记为 pendingCard，由界面显示“生成中”，不展示半截 JSON；
 *   - JSON 非法时返回 {ok:false, error}，界面显示解析失败卡片而不是崩溃。
 */

const SKYCARD_FENCE = /```(?:skycard|sky-card)[ \t]*\r?\n([\s\S]*?)```/g;
const SKYCARD_COMPLETE = /```(?:skycard|sky-card)[ \t]*\r?\n[\s\S]*?```/;
const SKYCARD_OPEN = /```(?:skycard|sky-card)\b/i;
const MAX_FEATURE_IDS = 40;

const normalizeCard = parsed => {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {ok: false, error: '功能卡片必须是一个 JSON 对象'};
    }
    // R21：注册表驱动的新协议（AI 只给卡片 ID 与功能 ID，样式由前端决定）
    const isFeatureSchema = Object.prototype.hasOwnProperty.call(parsed, 'cardId') ||
        Object.prototype.hasOwnProperty.call(parsed, 'card') ||
        Object.prototype.hasOwnProperty.call(parsed, 'features') ||
        Object.prototype.hasOwnProperty.call(parsed, 'featureIds') ||
        Object.prototype.hasOwnProperty.call(parsed, 'feature');
    if (isFeatureSchema) {
        const rawCardId = parsed.cardId !== undefined ? parsed.cardId : (parsed.card !== undefined ? parsed.card : 'feature-card');
        if (typeof rawCardId !== 'string' || !rawCardId.trim()) {
            return {ok: false, error: 'cardId 必须是非空字符串'};
        }
        const rawFeatures = parsed.features !== undefined
            ? parsed.features
            : (parsed.featureIds !== undefined
                ? parsed.featureIds
                : (parsed.feature !== undefined ? parsed.feature : []));
        if (!Array.isArray(rawFeatures)) {
            return {ok: false, error: 'features 必须是功能 ID 数组'};
        }
        const seen = new Set();
        const features = [];
        rawFeatures.forEach(item => {
            if (typeof item !== 'string') return;
            const id = item.trim();
            if (!id || seen.has(id) || features.length >= MAX_FEATURE_IDS) return;
            seen.add(id);
            features.push(id);
        });
        if (features.length === 0) {
            return {ok: false, error: 'features 不能为空，至少指定一个功能 ID'};
        }
        return {
            ok: true,
            card: {
                kind: 'feature',
                cardId: rawCardId.trim(),
                features
            }
        };
    }

    if (parsed.items !== undefined && !Array.isArray(parsed.items)) {
        return {ok: false, error: 'items 必须是数组'};
    }
    const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
    const items = rawItems.map(item => {
        if (item && typeof item === 'object' && !Array.isArray(item)) return item;
        if (typeof item === 'string') return {type: 'button', label: item, action: item};
        return {type: 'button', label: String(item == null ? '' : item)};
    });
    return {
        ok: true,
        card: {
            title: typeof parsed.title === 'string' ? parsed.title : '',
            description: typeof parsed.description === 'string' ? parsed.description : '',
            items
        }
    };
};

/**
 * 解析单个 skycard 代码块内容
 * @param {string} raw
 * @returns {{ok: true, card: object} | {ok: false, error: string}}
 */
export const parseSkyCard = raw => {
    let text = String(raw || '').trim();
    if (!text) return {ok: false, error: '功能卡片内容为空'};
    // 兼容模型在围栏里多写一行 json 标识
    if (/^json\s*\r?\n/i.test(text)) text = text.replace(/^json\s*\r?\n/i, '');
    let parsed;
    try {
        parsed = JSON.parse(text);
    } catch (error) {
        return {
            ok: false,
            error: `JSON 解析失败：${error && error.message ? error.message : String(error)}`
        };
    }
    return normalizeCard(parsed);
};

/**
 * 把回答文本切分为「Markdown 文本段」与「功能卡片段」
 * @param {string} text
 * @returns {{segments: Array<object>, pendingCard: boolean}}
 */
export const extractSkyCardSegments = text => {
    const source = typeof text === 'string' ? text : '';
    const segments = [];
    let cursor = 0;
    let match;
    SKYCARD_FENCE.lastIndex = 0;
    while ((match = SKYCARD_FENCE.exec(source)) !== null) {
        if (match.index > cursor) {
            const before = source.slice(cursor, match.index);
            if (before.trim()) segments.push({type: 'text', text: before});
        }
        const parsed = parseSkyCard(match[1]);
        segments.push({
            type: 'card',
            raw: match[1].trim(),
            ...(parsed.ok
                ? {card: parsed.card, error: ''}
                : {card: null, error: parsed.error})
        });
        cursor = SKYCARD_FENCE.lastIndex;
    }
    const tail = source.slice(cursor);
    let pendingCard = false;
    if (SKYCARD_OPEN.test(tail)) {
        const openIndex = tail.search(SKYCARD_OPEN);
        const before = tail.slice(0, openIndex);
        if (before.trim()) segments.push({type: 'text', text: before});
        pendingCard = true;
    } else if (tail.trim()) {
        segments.push({type: 'text', text: tail});
    }
    return {segments, pendingCard};
};

/**
 * 找到文本中第一个「完整闭合」的 skycard 代码块结束位置（闭合围栏之后的下标）。
 * 未闭合或不存在时返回 -1。
 * @param {string} text
 * @returns {number}
 */
export const findSkyCardTerminalIndex = text => {
    const source = typeof text === 'string' ? text : '';
    const match = SKYCARD_COMPLETE.exec(source);
    return match ? match.index + match[0].length : -1;
};

/**
 * 文本中是否已经出现完整闭合的 skycard 代码块。
 * @param {string} text
 * @returns {boolean}
 */
export const hasCompleteSkyCard = text => findSkyCardTerminalIndex(text) >= 0;

/**
 * R40：卡片即最终输出——截断完整 skycard 代码块之后的尾随文本。
 * 未出现完整卡片时原样返回。
 * @param {string} text
 * @returns {string}
 */
export const trimTextAfterSkyCard = text => {
    const source = typeof text === 'string' ? text : '';
    const terminalIndex = findSkyCardTerminalIndex(source);
    return terminalIndex >= 0 ? source.slice(0, terminalIndex) : source;
};

/**
 * R40：渲染层截断——保留到最后一个完整卡片段为止，丢弃卡片后的尾随文本段。
 * @param {Array<object>} segments
 * @returns {Array<object>}
 */
export const clipSkyCardSegments = segments => {
    const list = Array.isArray(segments) ? segments : [];
    let lastCard = -1;
    for (let i = 0; i < list.length; i += 1) {
        if (list[i] && list[i].type === 'card') lastCard = i;
    }
    return lastCard >= 0 ? list.slice(0, lastCard + 1) : list;
};

/** 去掉 skycard 块后的纯文本（用于复制回答等场景） */
export const stripSkyCards = text => {
    const {segments} = extractSkyCardSegments(text);
    return segments
        .filter(segment => segment.type === 'text')
        .map(segment => segment.text)
        .join('')
        .trim();
};