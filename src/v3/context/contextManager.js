/**
 * 上下文管理器（R1）
 * ---------------------------------------------------------------------------
 * 职责：
 *   1. 运行所有 supports=true 的 Provider，收集 ContextItem。
 *   2. 去重（同 id 保留后收集的版本）、估算 token。
 *   3. 按 TokenBudget 裁剪，生成 ContextBundle。
 *   4. 把 L0/L1/L2/L4 拼成 system，L3 还原成 ChatMessage[]。
 *
 * 不负责：调用模型、写审计、压缩历史（压缩由 compaction.js 提供，
 * 调用方在 build 前把摘要作为 L2 Provider 注入）。
 * ---------------------------------------------------------------------------
 */

import {createContextItem} from '../shared/types.js';
import {estimateTextTokens, estimateMessageTokens} from './tokenEstimator.js';
import {createTokenBudget, CONTEXT_LAYERS} from './tokenBudget.js';
import {buildSystemPrompt} from './systemPrompt.js';
import {extractAnchors} from './compaction.js';

const contentToText = content => {
    if (typeof content === 'string') return content;
    if (content === null || content === undefined) return '';
    try {
        return JSON.stringify(content, null, 2);
    } catch (error) {
        return String(content);
    }
};

const estimateItemTokens = item => {
    if (item.meta && item.meta.message) {
        return estimateMessageTokens(item.meta.message);
    }
    const text = contentToText(item.content);
    return estimateTextTokens(text) + 16;
};

export class ContextManager {
    /**
     * @param {object} options
     * @param {object} options.kernel AgentKernel（提供 listTools / invoke / getRevision）
     * @param {Array<object>} [options.providers]
     * @param {object} [options.budget] createTokenBudget 参数
     * @param {string[]} [options.preferences]
     * @param {string} [options.projectName]
     */
    constructor({kernel, providers = [], budget, preferences = [], projectName = ''} = {}) {
        if (!kernel) throw new Error('ContextManager 需要 kernel');
        this.kernel = kernel;
        this.providers = [];
        this.budget = createTokenBudget(budget || {contextWindow: 128000, maxOutput: 4096});
        this.preferences = preferences;
        this.projectName = projectName;
        providers.forEach(provider => this.register(provider));
    }

    /**
     * 注册 Provider；同 id 覆盖
     * @param {object} provider
     */
    register(provider) {
        if (!provider || !provider.id || typeof provider.collect !== 'function') {
            throw new Error('ContextProvider 必须包含 id 与 collect()');
        }
        this.providers = this.providers.filter(item => item.id !== provider.id);
        this.providers.push(provider);
        this.providers.sort((a, b) => (a.priority || 100) - (b.priority || 100));
    }

    /**
     * 组装一轮上下文
     * @param {object} turn
     * @param {string} [turn.sessionId]
     * @param {string} [turn.turnId]
     * @param {string} [turn.goal]
     * @param {Array<object>} [turn.messages] 历史消息（含当前用户消息）
     * @param {string} [turn.projectName]
     * @param {object} [turn.selection]
     * @param {object} [turn.runtime]
     * @param {string[]} [turn.preferences]
     * @param {string} [turn.summary] 已压缩的会话摘要（L2）
     * @returns {Promise<object>} ContextBundle
     */
    async build(turn = {}) {
        const context = {
            ...turn,
            projectName: turn.projectName || this.projectName,
            preferences: turn.preferences || this.preferences
        };
        const collected = [];

        for (const provider of this.providers) {
            if (typeof provider.supports === 'function' && !provider.supports(context)) continue;
            try {
                const items = await provider.collect(context);
                if (Array.isArray(items)) {
                    items.forEach(item => collected.push(createContextItem({
                        ...item,
                        revision: String(item.revision === undefined ? '0' : item.revision)
                    })));
                }
            } catch (error) {
                // Provider 失败不阻断对话：记录为一条 L1 警告，供模型知道缺失
                collected.push(createContextItem({
                    id: `context-error:${provider.id}`,
                    layer: 'L1',
                    source: `provider:${provider.id}`,
                    revision: String(this.kernel.getRevision()),
                    content: {available: false, provider: provider.id, error: error.message || String(error)}
                }));
            }
        }

        // 去重：同 id 以后收集的为准
        const byId = new Map();
        collected.forEach(item => byId.set(item.id, item));
        const deduped = Array.from(byId.values());

        // 统一估算 token
        deduped.forEach(item => {
            item.tokens = estimateItemTokens(item);
        });

        const plan = this.budget.plan(deduped);
        const accepted = plan.accepted;

        const systemParts = [];
        const historyMessages = [];
        const l4Summaries = [];

        accepted.forEach(item => {
            if (item.layer === 'L3' && item.meta && item.meta.message) {
                historyMessages.push(item.meta.message);
                return;
            }
            if (item.layer === 'L4' && item.meta && item.meta.kind === 'summary') {
                l4Summaries.push(contentToText(item.content));
                return;
            }
            if (item.layer === 'L0' || item.layer === 'L1' || item.layer === 'L2') {
                systemParts.push(contentToText(item.content));
            }
        });

        // 没有 L0 时给一个最简系统提示，避免请求裸奔
        if (!accepted.some(item => item.layer === 'L0')) {
            systemParts.unshift(buildSystemPrompt({
                tools: typeof this.kernel.listTools === 'function' ? this.kernel.listTools() : [],
                projectName: context.projectName,
                preferences: context.preferences,
                chatMode: context.chatMode
            }));
        }
        if (l4Summaries.length > 0) {
            systemParts.push(`## 工具结果摘要\n${l4Summaries.join('\n')}`);
        }

        const system = systemParts.filter(Boolean).join('\n\n');
        const anchors = extractAnchors(historyMessages);

        return {
            system,
            messages: historyMessages,
            items: accepted,
            dropped: plan.dropped,
            revision: this.kernel.getRevision(),
            anchors,
            report: {
                totalTokens: plan.totalTokens,
                inputBudget: plan.inputBudget,
                contextWindow: this.budget.contextWindow,
                maxOutput: this.budget.maxOutput,
                byLayer: plan.byLayer,
                droppedCount: plan.dropped.length,
                overBudget: plan.overBudget,
                layers: CONTEXT_LAYERS.reduce((acc, layer) => {
                    acc[layer] = plan.byLayer[layer] ? plan.byLayer[layer].used : 0;
                    return acc;
                }, {})
            }
        };
    }
}

export const createContextManager = options => new ContextManager(options);
