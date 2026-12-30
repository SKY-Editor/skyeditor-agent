/**
 * 会话压缩（R1 规则版）
 * ---------------------------------------------------------------------------
 * 不调用模型，先用确定性规则把旧消息压成结构化摘要：
 *   目标 / 已完成 / 关键实体 / 最近决定 / 未决
 * 锚点（角色名、文件名、能力 id、快照 id）必须保留。
 * R2 再把“规则摘要”替换成可校验的模型摘要，接口保持不变。
 * ---------------------------------------------------------------------------
 */

const ANCHOR_PATTERNS = [
    /(?:project|source|target|block|asset|runtime|debug|ui|file|git|collab|settings|search|model)\.[a-zA-Z][a-zA-Z0-9]*/g,
    /[^\s，。；：""'']+\.(?:js|json|sprite3|sb3|svg|png|jpg|mp3|wav)/gi,
    /(?:snapshot|block|target|asset)_[a-z0-9_-]+/gi,
    /「[^」]{1,40}」/g
];

const clip = (text, max) => {
    if (!text || typeof text !== 'string') return '';
    const clean = text.replace(/\s+/g, ' ').trim();
    return clean.length > max ? `${clean.slice(0, max)}…` : clean;
};

/**
 * 从消息里提取锚点
 * @param {Array<object>} messages
 * @returns {string[]}
 */
export const extractAnchors = messages => {
    const found = new Set();
    (Array.isArray(messages) ? messages : []).forEach(message => {
        const text = typeof message.content === 'string' ? message.content : '';
        ANCHOR_PATTERNS.forEach(pattern => {
            const matches = text.match(pattern);
            if (matches) matches.forEach(item => found.add(item));
        });
        if (Array.isArray(message.toolCalls)) {
            message.toolCalls.forEach(call => {
                if (call.name) found.add(call.name);
            });
        }
    });
    return Array.from(found).slice(0, 24);
};

/**
 * 生成规则摘要
 * @param {Array<object>} messages 旧消息（按时间顺序）
 * @param {object} [options]
 * @param {number} [options.maxChars] 摘要总长度上限
 * @returns {string}
 */
export const summarizeMessages = (messages, {maxChars = 1600} = {}) => {
    const list = Array.isArray(messages) ? messages : [];
    const goals = [];
    const done = [];
    const decisions = [];
    const pending = [];
    const tools = new Set();

    list.forEach(message => {
        const text = typeof message.content === 'string' ? message.content : '';
        if (message.role === 'user' && text) {
            if (goals.length < 3) goals.push(clip(text, 120));
        }
        if (message.role === 'assistant') {
            if (text && decisions.length < 4) decisions.push(clip(text, 120));
            if (Array.isArray(message.toolCalls)) {
                message.toolCalls.forEach(call => {
                    if (call.name) tools.add(call.name);
                });
            }
        }
        if (message.role === 'tool' && text) {
            if (done.length < 5) done.push(clip(text, 100));
        }
    });

    const anchors = extractAnchors(list);
    const lines = ['【会话摘要】'];
    if (goals.length > 0) lines.push(`目标：${goals.join('；')}`);
    if (done.length > 0) lines.push(`已完成：${done.join('；')}`);
    if (tools.size > 0) lines.push(`调用过的工具：${Array.from(tools).join('、')}`);
    if (decisions.length > 0) lines.push(`最近决定：${decisions.join('；')}`);
    if (anchors.length > 0) lines.push(`关键实体：${anchors.join('、')}`);
    if (pending.length > 0) lines.push(`未决：${pending.join('；')}`);

    const result = lines.join('\n');
    return result.length > maxChars ? `${result.slice(0, maxChars)}…` : result;
};

/**
 * 是否需要压缩
 * @param {object} options
 * @param {number} options.usedTokens
 * @param {number} options.budgetTokens
 * @param {number} [options.threshold] 默认 85%
 * @returns {boolean}
 */
export const shouldCompact = ({usedTokens, budgetTokens, threshold = 0.85}) => {
    if (!Number.isFinite(usedTokens) || !Number.isFinite(budgetTokens) || budgetTokens <= 0) return false;
    return usedTokens / budgetTokens >= threshold;
};

/**
 * 把消息切成“旧消息（待摘要）”和“最近消息（原样保留）”
 * @param {Array<object>} messages
 * @param {number} [keepRecent]
 * @returns {{older: Array<object>, recent: Array<object>}}
 */
export const splitForCompaction = (messages, keepRecent = 6) => {
    const list = Array.isArray(messages) ? messages : [];
    if (list.length <= keepRecent) return {older: [], recent: list};
    return {
        older: list.slice(0, list.length - keepRecent),
        recent: list.slice(list.length - keepRecent)
    };
};
