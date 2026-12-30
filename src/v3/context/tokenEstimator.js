/**
 * Token 估算（R1）
 * ---------------------------------------------------------------------------
 * Provider 返回 usage 之前，上下文组装必须能估算预算。这里用保守启发式：
 *   - CJK / 全角字符：1 字符 ≈ 1 token
 *   - ASCII 字母数字：4 字符 ≈ 1 token
 *   - 其他符号 / 空白：2 字符 ≈ 1 token
 * 估算值向上取整，并乘安全系数。真实 usage 到达后由 TokenMeter 校正。
 * ---------------------------------------------------------------------------
 */

const CJK_REGEX = /[\u3000-\u303f\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;

const SAFETY_FACTOR = 1.08;

/**
 * 估算一段文本的 token 数
 * @param {string} text
 * @returns {number}
 */
export const estimateTextTokens = text => {
    if (!text || typeof text !== 'string') return 0;
    let cjk = 0;
    let ascii = 0;
    let other = 0;
    for (const char of text) {
        if (CJK_REGEX.test(char)) cjk += 1;
        else if (/[\x20-\x7e]/.test(char)) ascii += 1;
        else other += 1;
    }
    const raw = cjk + ascii / 4 + other / 2;
    return Math.max(1, Math.ceil(raw * SAFETY_FACTOR));
};

/**
 * 估算多模态片段；图片按 1024 tokens 保守计入（不同 provider 差异很大）
 * @param {Array<object>} parts
 * @returns {number}
 */
export const estimateContentPartsTokens = parts => {
    if (!Array.isArray(parts)) return 0;
    let total = 0;
    parts.forEach(part => {
        if (!part || typeof part !== 'object') return;
        if (part.type === 'text') total += estimateTextTokens(part.text || '');
        else if (part.type === 'image_url' || part.type === 'image') total += 1024;
        else total += 64;
    });
    return total;
};

/**
 * 估算一条消息（content + contentParts + toolCalls）
 * @param {import('../shared/types.js').ChatMessage} message
 * @returns {number}
 */
export const estimateMessageTokens = message => {
    if (!message || typeof message !== 'object') return 0;
    let total = 4; // role / 分隔符开销
    if (typeof message.content === 'string') total += estimateTextTokens(message.content);
    if (Array.isArray(message.contentParts)) total += estimateContentPartsTokens(message.contentParts);
    if (Array.isArray(message.toolCalls)) {
        message.toolCalls.forEach(call => {
            total += estimateTextTokens(call.name || '');
            total += estimateTextTokens(call.arguments || '');
            total += 8;
        });
    }
    if (message.toolCallId) total += 8;
    return total;
};

/**
 * 估算消息数组
 * @param {Array<object>} messages
 * @returns {number}
 */
export const estimateMessagesTokens = messages => {
    if (!Array.isArray(messages)) return 0;
    return messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
};

/**
 * 估算工具 schema 的 token（JSON 序列化后按文本计）
 * @param {Array<object>} tools
 * @returns {number}
 */
export const estimateToolsTokens = tools => {
    if (!Array.isArray(tools) || tools.length === 0) return 0;
    try {
        return estimateTextTokens(JSON.stringify(tools));
    } catch (error) {
        return tools.length * 120;
    }
};

/**
 * 估算一次 ChatRequest 的输入 token
 * @param {object} request
 * @returns {number}
 */
export const estimateChatRequestTokens = request => {
    if (!request || typeof request !== 'object') return 0;
    let total = 0;
    if (typeof request.system === 'string') total += estimateTextTokens(request.system);
    total += estimateMessagesTokens(request.messages);
    total += estimateToolsTokens(request.tools);
    return total;
};

export const TOKEN_ESTIMATOR_DEFAULTS = {
    safetyFactor: SAFETY_FACTOR
};
