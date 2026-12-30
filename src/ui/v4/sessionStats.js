/**
 * R44：会话底部状态栏数据计算（纯函数，无 React / DOM 依赖，可在 node 单测）
 * ---------------------------------------------------------------------------
 * - 轮/步：直接由消息流统计（user 消息数 / assistant 消息数）
 * - 速度与耗时：来自 session.stats（runtime 在每步模型流 / 工具执行时累计）
 * - Token 用量：来自 TokenMeter 的会话 usage 快照
 * - 上下文构成：来自 session.stats.context（旧会话缺失时用消息估算兜底并标记近似）
 */
import {estimateTextTokens} from '../../v3/context/tokenEstimator.js';
import {normalizeSessionStats} from '../../v3/shared/sessionStats.js';

const trimZero = text => String(text).replace(/\.0$/, '');

/** 紧凑 token 数：74.7M / 245K / 1.8K / 940 */
export const formatCompactTokens = value => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '0';
    if (n >= 1e9) return `${trimZero((n / 1e9).toFixed(1))}B`;
    if (n >= 1e6) return `${trimZero((n / 1e6).toFixed(1))}M`;
    if (n >= 1e3) return `${trimZero((n / 1e3).toFixed(1))}K`;
    return String(Math.round(n));
};

/** 模型上下文上限：1M / 128K / 4096（与模型设置页口径一致） */
export const formatTokenLimit = value => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '';
    if (n % 1048576 === 0) return `${n / 1048576}M`;
    if (n % 1000000 === 0) return `${n / 1000000}M`;
    if (n % 1000 === 0) return `${n / 1000}K`;
    return String(n);
};

export const formatInt = value => {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return '0';
    return Math.round(n).toLocaleString('en-US');
};

/** 累计耗时：391分1秒 / 52分49秒 / 45秒（分钟不折算为小时，与参考口径一致） */
export const formatDuration = ms => {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const totalSeconds = Math.max(1, Math.round(n / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    if (minutes > 0) return `${minutes}分${seconds}秒`;
    return `${seconds}秒`;
};

/** 首 token 平均耗时：8.2秒；超过 1 分钟按 X分Y秒 */
export const formatLatency = ms => {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '—';
    if (n >= 60000) return formatDuration(n);
    return `${(n / 1000).toFixed(1)}秒`;
};

/** 输出速度：34 tok/s */
export const formatTps = tps => {
    const n = Number(tps);
    if (!Number.isFinite(n) || n <= 0) return '— tok/s';
    if (n >= 10) return `${Math.round(n)} tok/s`;
    return `${trimZero(n.toFixed(1))} tok/s`;
};

/** 旧会话 / 缺 stats 时：把 UI 消息视图粗略折算为 token 数 */
export const estimateViewMessagesTokens = messages => {
    if (!Array.isArray(messages)) return 0;
    let total = 0;
    messages.forEach(message => {
        if (!message || typeof message !== 'object') return;
        if (message.role === 'user') {
            total += 4 + estimateTextTokens(String(message.content || ''));
            if (Array.isArray(message.attachments)) total += message.attachments.length * 256;
        } else if (message.role === 'assistant') {
            total += 4 + estimateTextTokens(String(message.content || ''));
            if (message.reasoning) total += estimateTextTokens(String(message.reasoning));
        } else if (message.role === 'tool') {
            total += 8 + estimateTextTokens(String(message.resultText || message.args || ''));
        }
    });
    return total;
};

export const buildSessionStatus = ({messages, usage, modelInfo, stats} = {}) => {
    const list = Array.isArray(messages) ? messages : [];
    let rounds = 0;
    let steps = 0;
    list.forEach(message => {
        if (!message) return;
        if (message.role === 'user') rounds += 1;
        else if (message.role === 'assistant') steps += 1;
    });

    const srcUsage = usage && typeof usage === 'object' ? usage : {};
    const input = Math.max(0, Number(srcUsage.inputTokens) || 0);
    const output = Math.max(0, Number(srcUsage.outputTokens) || 0);
    const cachedRaw = Math.max(0, Number(srcUsage.cachedTokens) || 0);
    const cached = Math.min(cachedRaw, input);
    const uncached = Math.max(0, input - cached);
    const total = input + output || Math.max(0, Number(srcUsage.totalTokens) || 0);
    const cacheHitRate = input > 0 ? (cached / input) * 100 : 0;

    const st = normalizeSessionStats(stats);
    const tps = st.genMs > 0 && st.genTokens > 0 ? st.genTokens / (st.genMs / 1000) : null;
    const ttftMs = st.ttftCount > 0 ? st.ttftMsTotal / st.ttftCount : null;

    const modelWindow = Number(modelInfo && modelInfo.contextWindow) || 0;
    const hasBreakdown = !!st.context;
    let context = null;
    if (hasBreakdown) {
        context = {
            used: st.context.used,
            window: modelWindow || st.context.window,
            system: st.context.system,
            tools: st.context.tools,
            messages: st.context.messages,
            approximate: !!st.context.approximate
        };
    } else {
        const estimatedMessages = estimateViewMessagesTokens(list);
        if (estimatedMessages > 0 || modelWindow > 0) {
            context = {
                used: estimatedMessages,
                window: modelWindow,
                system: null,
                tools: null,
                messages: estimatedMessages,
                approximate: true
            };
        }
    }
    let contextPercent = null;
    if (context && context.window > 0 && context.used > 0) {
        contextPercent = Math.min(100, Math.max(0, (context.used / context.window) * 100));
    }

    return {
        rounds,
        steps,
        tps,
        modelMs: st.modelMs,
        toolMs: st.toolMs,
        ttftMs,
        usage: {
            input,
            output,
            cached,
            uncached,
            total,
            cacheHitRate,
            cacheHitText: `${Math.round(cacheHitRate)}%`
        },
        context: context ? {
            ...context,
            percent: contextPercent,
            percentText: contextPercent === null ? '—' : `${Math.round(contextPercent)}%`
        } : null
    };
};