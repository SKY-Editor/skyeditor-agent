/**
 * R44：会话级运行统计（持久化到 session.stats）
 * ---------------------------------------------------------------------------
 * 记录最近一次会话累计的模型/工具耗时、TTFT、输出速度与上下文构成；
 * 仅作为底部状态栏的数据来源，旧会话缺省时返回空统计，不影响任何既有字段。
 */

const nonNegative = value => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

const count = value => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

export const createEmptySessionStats = () => ({
    modelMs: 0,
    toolMs: 0,
    ttftMsTotal: 0,
    ttftCount: 0,
    genMs: 0,
    genTokens: 0,
    context: null,
    updatedAt: 0
});

export const normalizeContextStats = raw => {
    if (!raw || typeof raw !== 'object') return null;
    const used = nonNegative(raw.used);
    const windowSize = nonNegative(raw.window);
    const system = nonNegative(raw.system);
    const tools = nonNegative(raw.tools);
    const messages = nonNegative(raw.messages);
    if (used <= 0 && windowSize <= 0 && system <= 0 && tools <= 0 && messages <= 0) return null;
    return {
        used: used || (system + tools + messages),
        system,
        tools,
        messages,
        window: windowSize,
        approximate: !!raw.approximate,
        updatedAt: nonNegative(raw.updatedAt)
    };
};

export const normalizeSessionStats = raw => {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
        modelMs: nonNegative(src.modelMs),
        toolMs: nonNegative(src.toolMs),
        ttftMsTotal: nonNegative(src.ttftMsTotal),
        ttftCount: count(src.ttftCount),
        genMs: nonNegative(src.genMs),
        genTokens: nonNegative(src.genTokens),
        context: normalizeContextStats(src.context),
        updatedAt: nonNegative(src.updatedAt)
    };
};

export const hasSessionStats = raw => {
    const stats = normalizeSessionStats(raw);
    return stats.modelMs > 0 ||
        stats.toolMs > 0 ||
        stats.ttftCount > 0 ||
        stats.genMs > 0 ||
        stats.genTokens > 0 ||
        !!stats.context;
};