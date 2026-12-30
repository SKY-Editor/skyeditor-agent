/**
 * AgentRuntime（R2：工具循环）
 * ---------------------------------------------------------------------------
 * 一条对话链路：
 *   user text → beginTurn → ContextBundle → ChatRequest → 流式输出
 *   → 有 tool_calls 就执行真实编辑器能力 → 工具结果回填 → 继续请求
 *   → 直到模型不再调用工具 / 达到步数上限 / 出错
 *
 * 约束：
 *   - 工具名 project__getOverview → 能力 project.getOverview
 *   - 连续重复的同一 (name, arguments) 最多执行 2 次，防止模型原地打转；
 *     中间穿插其它工具调用或完成一轮“读取 → 写入 → 再读取”后计数重新开始，
 *     不再把正常的多步长工作流误判为重复调用
 *   - 工具结果超过 8000 字符截断，避免上下文爆炸
 *   - 所有工具结果都写回 session.messages，供下一轮上下文使用
 *   - 每步开始时先发 {type:'step-start', step}，界面据此展示“正在思考下一步”
 *   - R4：工具结果带 ui 字段（如 ui.render）时额外发一个 {type:'ui', ui} 事件给界面渲染卡片；
 *         dispatchUIEvent() 把卡片上用户点的事件回传为一次真实能力调用。
 *   - R17：默认单轮工具循环上限提高到 64 步；即使达到上限，也会执行完最后一步已请求的
 *     工具调用并保留结果，避免在会话里留下没有 tool 响应的悬空 tool_calls。
 * ---------------------------------------------------------------------------
 */

import {AgentError, ERROR_CODES} from '../shared/errors.js';
import {normalizeChatMode} from '../shared/chatModes.js';
import {normalizeSessionStats} from '../shared/sessionStats.js';
import {estimateTextTokens, estimateMessagesTokens, estimateToolsTokens} from '../context/tokenEstimator.js';
import {createUIDispatcher} from '../ui/uiDispatcher.js';
import {resolvePendingAsk} from '../ui/askBroker.js';
import {findSkyCardTerminalIndex} from '../ui/skyCardSyntax.js';

const TOOL_RESULT_LIMIT = 8000;
const MAX_TOOL_REPEAT = 2;
export const DEFAULT_MAX_STEPS = 64;

const toolNameToCapability = name => String(name || '').replace('__', '.');

const serializeToolResult = result => {
    let text;
    try {
        text = JSON.stringify(result);
    } catch (error) {
        text = JSON.stringify({ok: false, error: {code: ERROR_CODES.INTERNAL, message: '工具结果无法序列化'}});
    }
    if (typeof text !== 'string') text = String(text);
    if (text.length > TOOL_RESULT_LIMIT) {
        return `${text.slice(0, TOOL_RESULT_LIMIT)}…[truncated ${text.length - TOOL_RESULT_LIMIT} chars]`;
    }
    return text;
};

const mergeUsage = (total, usage) => {
    if (!usage) return total;
    return {
        inputTokens: total.inputTokens + (Number(usage.inputTokens) || 0),
        outputTokens: total.outputTokens + (Number(usage.outputTokens) || 0),
        cachedTokens: total.cachedTokens + (Number(usage.cachedTokens) || 0)
    };
};

export class AgentRuntime {
    /**
     * @param {object} options
     * @param {object} options.kernel
     * @param {object} options.contextManager
     * @param {object} options.chatClient
     * @param {object} [options.meter]
     * @param {object} [options.registry]
     */
    constructor({kernel, contextManager, chatClient, meter, registry, persistence} = {}) {
        if (!kernel) throw new Error('AgentRuntime 需要 kernel');
        if (!contextManager) throw new Error('AgentRuntime 需要 contextManager');
        if (!chatClient) throw new Error('AgentRuntime 需要 chatClient');
        this.kernel = kernel;
        this.contextManager = contextManager;
        this.chatClient = chatClient;
        this.meter = meter || null;
        this.registry = registry || null;
        // R5：会话持久化桥（可选）。每轮对话收尾时保存，保存失败不影响对话结果。
        this.persistence = persistence || null;
        this.uiDispatcher = createUIDispatcher({kernel: this.kernel});
    }

    async persistSession(sessionId) {
        if (!this.persistence || typeof this.persistence.scheduleSave !== 'function') return false;
        try {
            return await this.persistence.scheduleSave(sessionId);
        } catch (error) {
            return false;
        }
    }

    /**
     * 回传生成式 UI 的事件（按钮点击 / 表单提交 / 选择）
     * @param {object} event 见 uiDispatcher.dispatch
     * @returns {Promise<object>} 能力调用结果，或 {ok:true, kind:'prompt', prompt}
     */
    async dispatchUIEvent(event = {}) {
        try {
            return await this.uiDispatcher.dispatch(event);
        } catch (error) {
            return {
                ok: false,
                error: {
                    code: error && error.code ? error.code : ERROR_CODES.INTERNAL,
                    message: error && error.message ? error.message : String(error)
                }
            };
        }
    }

    /**
     * R18：回传询问卡片（ui.ask）的用户回答 / 取消，唤醒挂起中的工具调用。
     * @param {{sessionId?: string, toolCallId?: string, cancelled?: boolean, answers?: Array}} payload
     * @returns {{ok: boolean, error?: {code: string, message: string}}}
     */
    resolveAsk(payload = {}) {
        return resolvePendingAsk(payload);
    }

    ensureSession(sessionId, {title = '', projectId = ''} = {}) {
        let session = sessionId ? this.kernel.getSession(sessionId) : null;
        if (!session) session = this.kernel.createSession({id: sessionId, title, projectId});
        if (!Array.isArray(session.messages)) session.messages = [];
        return session;
    }

    /**
     * 执行单个工具调用（能力调用）
     * 写能力的 baseRev 由运行时注入：取本轮最近一次读到的 revision。
     * 模型不需要（也无法）在参数里传 baseRev；若项目在读与写之间被改动，
     * 注入的旧 revision 会让 Registry 返回 E_CONFLICT，由模型重新读取。
     * @param {object} call {id, name, arguments}
     * @param {object} context {sessionId, turnId, repeat, baseRev}
     *        repeat 记录“连续相同调用”的签名与次数：只有连续重复才累计，
     *        中途执行其它工具或参数变化会重新计数，避免误伤正常的长工作流。
     * @returns {Promise<object>} kernel.invoke 的结果
     */
    async executeToolCall(call, {sessionId, turnId, repeat, baseRev, signal, repeatLimit = MAX_TOOL_REPEAT} = {}) {
        const capabilityId = toolNameToCapability(call.name);
        let args;
        try {
            args = call.arguments ? JSON.parse(call.arguments) : {};
        } catch (error) {
            return {
                ok: false,
                error: {
                    code: ERROR_CODES.INPUT_INVALID,
                    message: `工具参数不是合法 JSON：${String(call.arguments || '').slice(0, 200)}`
                }
            };
        }
        if (!args || typeof args !== 'object' || Array.isArray(args)) {
            return {
                ok: false,
                error: {code: ERROR_CODES.INPUT_INVALID, message: '工具参数必须是 JSON 对象'}
            };
        }

        const signature = `${call.name}:${call.arguments || '{}'}`;
        if (repeat && typeof repeat === 'object') {
            if (repeat.signature === signature) repeat.count = (repeat.count || 0) + 1;
            else {
                repeat.signature = signature;
                repeat.count = 1;
            }
            if (repeat.count > repeatLimit) {
                return {
                    ok: false,
                    error: {
                        code: 'E_TOOL_REPEAT',
                        message: `同一工具与参数已连续执行 ${repeatLimit} 次，请改用其它方式、检查上次结果或直接回答`
                    }
                };
            }
        }

        try {
            return await this.kernel.invoke(capabilityId, args, {
                sessionId,
                turnId,
                toolCallId: call.id || '',
                ...(Number.isInteger(baseRev) ? {baseRev} : {}),
                ...(signal ? {signal} : {})
            });
        } catch (error) {
            return {
                ok: false,
                error: {
                    code: error && error.code ? error.code : ERROR_CODES.INTERNAL,
                    message: error && error.message ? error.message : String(error)
                }
            };
        }
    }

    /**
     * 流式对话（含工具循环）
     * @param {object} options
     * @param {string} [options.sessionId]
     * @param {string} options.text 本轮用户输入
     * @param {string} [options.model] provider/model 或路由键
     * @param {Array<object>} [options.messages] 覆盖会话历史
     * @param {string} [options.summary] 已压缩摘要
     * @param {object} [options.selection]
     * @param {Array<object>} [options.contentParts] 多模态内容片段（文本 / image_url）
     * @param {Array<object>} [options.attachments] 附件元信息（用于会话恢复展示）
     * @param {string} [options.reasoningEffort] 推理档位对应的 API 参数值
     * @param {number} [options.temperature]
     * @param {number} [options.maxTokens]
     * @param {string} [options.chatMode] 对话模式：default | creator
     * @param {number} [options.maxSteps] 最多模型请求轮次，默认 DEFAULT_MAX_STEPS（64）
     * @param {number} [options.maxToolRepeat] 连续相同工具调用上限，默认 MAX_TOOL_REPEAT（2）
     * @param {boolean} [options.executeTools] 是否执行工具，默认 true
     * @param {AbortSignal} [options.signal]
     * @returns {AsyncGenerator<object>}
     */
    async *chat({
        sessionId,
        text,
        model = 'default',
        messages,
        summary,
        selection,
        contentParts,
        attachments,
        reasoningEffort,
        temperature,
        maxTokens,
        chatMode = 'default',
        maxSteps = DEFAULT_MAX_STEPS,
        maxToolRepeat = MAX_TOOL_REPEAT,
        executeTools = true,
        signal
    } = {}) {
        if (typeof text !== 'string' || text.trim() === '') {
            yield {type: 'error', error: {code: ERROR_CODES.INPUT_INVALID, message: '用户输入不能为空'}};
            return;
        }
        // R30：每次新的用户任务开始时重置「本任务」预算计数（跨工具循环步骤仍累计），
        // 避免旧版把 task 当成本机终身累计导致免费模型也在 200k 后被永久阻断；
        // 会话预算（session）与今日预算（day）仍然持续累计、不受影响。
        if (this.meter && typeof this.meter.resetTask === 'function') {
            this.meter.resetTask();
        }
        const session = this.ensureSession(sessionId);
        session.updatedAt = Date.now();
        const normalizedChatMode = normalizeChatMode(chatMode);
        const turn = this.kernel.beginTurn(session.id, {goal: text});
        turn.chatMode = normalizedChatMode;
        const providedMessages = Array.isArray(messages);
        const history = providedMessages ? messages.slice() : session.messages.slice();
        // 每轮用户输入都必须落库：同一句话连续发送两次也是两条真实消息，
        // 不能因为内容相同就被吞掉。
        const userMessage = {
            role: 'user',
            content: text,
            createdAt: Date.now(),
            ...(Array.isArray(contentParts) && contentParts.length > 0 ? {contentParts} : {}),
            ...(Array.isArray(attachments) && attachments.length > 0 ? {attachments} : {})
        };
        history.push(userMessage);
        if (!providedMessages) session.messages.push(userMessage);

        const toolCallsLog = [];
        // 连续重复调用检测：仅当相邻两次调用签名相同时累计
        const repeat = {signature: '', count: 0};
        const requestedSteps = Number(maxSteps);
        const stepLimit = Number.isFinite(requestedSteps) && requestedSteps >= 1
            ? Math.floor(requestedSteps)
            : DEFAULT_MAX_STEPS;
        const requestedRepeat = Number(maxToolRepeat);
        const repeatLimit = Number.isFinite(requestedRepeat) && requestedRepeat >= 1
            ? Math.floor(requestedRepeat)
            : MAX_TOOL_REPEAT;
        // 本轮最近一次读到的 revision：作为写能力 baseRev 的注入源
        let observedRevision = null;
        let totalUsage = {inputTokens: 0, outputTokens: 0, cachedTokens: 0};
        let lastBundle = null;
        let failed = false;
        let limitReached = false;
        let stepsUsed = 0;
        let lastProvider = '';
        let lastModel = '';
        // R44：会话累计统计（模型/工具耗时、TTFT、输出速度、上下文构成）
        const sessionStats = normalizeSessionStats(session.stats);

        for (let step = 1; step <= stepLimit; step += 1) {
            if (signal && signal.aborted) break;
            stepsUsed = step;
            // 每个模型步骤开始先通知界面：此刻起一直是“正在工作”，直到下一步输出或整轮结束
            yield {type: 'step-start', step};
            let bundle;
            try {
                bundle = await this.contextManager.build({
                    sessionId: session.id,
                    turnId: turn.id,
                    goal: text,
                    messages: history,
                    summary,
                    selection,
                    chatMode: normalizedChatMode
                });
            } catch (error) {
                const agentError = error instanceof AgentError
                    ? error
                    : new AgentError(ERROR_CODES.INTERNAL, error.message || '上下文组装失败');
                turn.status = 'failed';
                turn.error = agentError.toJSON();
                sessionStats.updatedAt = Date.now();
                session.stats = normalizeSessionStats(sessionStats);
                this.kernel.endTurn(session.id, turn.id, 'failed');
                await this.persistSession(session.id);
                yield {type: 'error', error: agentError.toJSON()};
                return;
            }
            lastBundle = bundle;

            const reasoningValue = typeof reasoningEffort === 'string' ? reasoningEffort.trim() : '';
            const request = {
                model,
                system: bundle.system,
                messages: bundle.messages,
                tools: typeof this.kernel.listTools === 'function' ? this.kernel.listTools({sessionId: session.id}) : [],
                ...(reasoningValue ? {reasoningEffort: reasoningValue} : {}),
                ...(typeof temperature === 'number' ? {temperature} : {}),
                ...(typeof maxTokens === 'number' ? {maxTokens} : {}),
                metadata: {sessionId: session.id, turnId: turn.id, step}
            };

            // R44：上下文构成估算（system / tools / messages）；真实 usage 到达后按输入 token 等比校正
            const estimatedSystemTokens = estimateTextTokens(bundle.system);
            const estimatedToolsTokens = estimateToolsTokens(request.tools);
            const estimatedMessagesTokens = estimateMessagesTokens(bundle.messages);
            const estimatedContextTotal = estimatedSystemTokens + estimatedToolsTokens + estimatedMessagesTokens;
            const contextWindow = Number(bundle.report && bundle.report.contextWindow) || 0;
            let stepContext = {
                used: estimatedContextTotal,
                system: estimatedSystemTokens,
                tools: estimatedToolsTokens,
                messages: estimatedMessagesTokens,
                window: contextWindow,
                approximate: true,
                updatedAt: Date.now()
            };

            let assistantText = '';
            // 本轮推理流：模型返回 reasoning（OpenAI reasoning_content / Anthropic thinking / Gemini thought）时
            // 随 assistant 消息一起落入会话，供「已思考」折叠在历史恢复后继续展示。
            let assistantReasoning = '';
            const toolCalls = [];
            let stepUsage = null;
            let stepFailed = false;
            // R10：记录该步最后一个正文分片到达时间与模型标识，供消息操作栏展示
            let stepLastTextAt = 0;
            let stepProvider = '';
            let stepModel = '';
            // R40：卡片即最终输出——一旦流里出现完整 skycard，截断尾随文本并立即结束本轮；
            // 同时记录思考耗时，历史恢复后顶部「深度思考」仍能显示「已完成 用时 X秒」。
            const stepStartedAt = Date.now();
            let stepFirstOutputAt = 0;
            let stepLastOutputAt = 0;
            let stepThinkEndedAt = 0;
            let skyCardTerminal = false;
            let terminalUiCard = false;

            for await (const chunk of this.chatClient.stream(request, {signal})) {
                if (skyCardTerminal) break;
                const chunkAt = Date.now();
                const outputChunk = (chunk.type === 'text' && chunk.delta) ||
                    (chunk.type === 'reasoning' && chunk.delta) ||
                    (chunk.type === 'tool-call' && chunk.toolCall);
                if (outputChunk) {
                    if (!stepFirstOutputAt) stepFirstOutputAt = chunkAt;
                    stepLastOutputAt = chunkAt;
                }
                let forwardedChunk = chunk;
                if (chunk.type === 'text' && chunk.delta) {
                    let delta = typeof chunk.delta === 'string' ? chunk.delta : String(chunk.delta);
                    const combined = assistantText + delta;
                    const terminalIndex = findSkyCardTerminalIndex(combined);
                    if (terminalIndex >= 0) {
                        const keepLength = Math.max(0, terminalIndex - assistantText.length);
                        delta = delta.slice(0, keepLength);
                        assistantText = combined.slice(0, terminalIndex);
                        skyCardTerminal = true;
                    } else {
                        assistantText = combined;
                    }
                    if (assistantReasoning && !stepThinkEndedAt) stepThinkEndedAt = Date.now();
                    if (delta) stepLastTextAt = Date.now();
                    if (delta !== chunk.delta) forwardedChunk = {...chunk, delta};
                }
                if (chunk.type === 'reasoning' && chunk.delta) assistantReasoning += chunk.delta;
                if (chunk.provider) { stepProvider = String(chunk.provider); lastProvider = stepProvider; }
                if (chunk.model) { stepModel = String(chunk.model); lastModel = stepModel; }
                if (chunk.type === 'tool-call' && chunk.toolCall) {
                    const existing = toolCalls.find(call => call.id && call.id === chunk.toolCall.id);
                    if (existing) {
                        existing.name = chunk.toolCall.name || existing.name;
                        existing.arguments = chunk.toolCall.arguments || existing.arguments;
                    } else {
                        toolCalls.push({...chunk.toolCall});
                    }
                }
                if (chunk.type === 'usage') {
                    stepUsage = chunk.usage;
                    totalUsage = mergeUsage(totalUsage, chunk.usage);
                }
                if (chunk.type === 'error') stepFailed = true;
                // 中间步骤的 done 不能当成整轮结束，否则 UI 会在第一次工具调用后停住
                const hasTextDelta = forwardedChunk.type !== 'text' || !!forwardedChunk.delta;
                if (hasTextDelta) {
                    const forwarded = forwardedChunk.type === 'done'
                        ? {...forwardedChunk, type: 'step-done', step}
                        : {...forwardedChunk, ...((forwardedChunk.type === 'text' || forwardedChunk.type === 'reasoning') ? {step} : {})};
                    yield forwarded;
                }
                // 完整 skycard 已经输出：不再读取后续“我找到了/还有什么需要”等尾随分片与工具调用
                if (skyCardTerminal) break;
            }
            // R44：记录本步模型耗时 / TTFT / 输出速度；有真实 usage.inputTokens 时按估算比例校正上下文构成
            const stepEndedAt = Date.now();
            sessionStats.modelMs += Math.max(0, stepEndedAt - stepStartedAt);
            if (stepFirstOutputAt > 0) {
                sessionStats.ttftMsTotal += Math.max(0, stepFirstOutputAt - stepStartedAt);
                sessionStats.ttftCount += 1;
            }
            if (stepUsage && stepFirstOutputAt > 0 && stepLastOutputAt > stepFirstOutputAt) {
                const stepGenMs = stepLastOutputAt - stepFirstOutputAt;
                const stepOutputTokens = Number(stepUsage.outputTokens) || 0;
                if (stepOutputTokens > 0) {
                    sessionStats.genMs += stepGenMs;
                    sessionStats.genTokens += stepOutputTokens;
                }
            }
            const actualInputTokens = stepUsage ? Number(stepUsage.inputTokens) || 0 : 0;
            if (actualInputTokens > 0) {
                if (estimatedContextTotal > 0) {
                    const systemTokens = Math.round((estimatedSystemTokens / estimatedContextTotal) * actualInputTokens);
                    const toolsTokens = Math.round((estimatedToolsTokens / estimatedContextTotal) * actualInputTokens);
                    stepContext = {
                        ...stepContext,
                        used: actualInputTokens,
                        system: systemTokens,
                        tools: toolsTokens,
                        messages: Math.max(0, actualInputTokens - systemTokens - toolsTokens),
                        approximate: false,
                        updatedAt: Date.now()
                    };
                } else {
                    stepContext = {
                        ...stepContext,
                        used: actualInputTokens,
                        messages: actualInputTokens,
                        approximate: false,
                        updatedAt: Date.now()
                    };
                }
            }
            sessionStats.context = stepContext;
            sessionStats.updatedAt = Date.now();
            if (skyCardTerminal) toolCalls.length = 0;

            if (stepUsage) turn.usage = {...totalUsage};
            if (signal && signal.aborted) break;
            if (stepFailed) {
                failed = true;
                break;
            }

            let thinkMs = 0;
            if (assistantReasoning) {
                if (!stepThinkEndedAt) stepThinkEndedAt = Date.now();
                thinkMs = Math.max(1, Math.round((stepThinkEndedAt - stepStartedAt) / 1000));
            }

            if (assistantText || toolCalls.length > 0 || assistantReasoning) {
                const assistantMessage = {
                    role: 'assistant',
                    content: assistantText,
                    ...(assistantReasoning ? {reasoning: assistantReasoning} : {}),
                    ...(thinkMs > 0 ? {thinkMs} : {}),
                    ...(toolCalls.length > 0 ? {toolCalls} : {}),
                    ...(stepLastTextAt > 0 ? {finishedAt: stepLastTextAt} : {}),
                    ...(stepUsage ? {usage: {
                        inputTokens: Number(stepUsage.inputTokens) || 0,
                        outputTokens: Number(stepUsage.outputTokens) || 0,
                        cachedTokens: Number(stepUsage.cachedTokens) || 0
                    }} : {}),
                    ...(stepProvider ? {provider: stepProvider} : {}),
                    ...(stepModel ? {model: stepModel} : {})
                };
                history.push(assistantMessage);
                session.messages.push(assistantMessage);
            }

            if (skyCardTerminal) break;
            if (!executeTools || toolCalls.length === 0) break;
            // 到达上限的这一步已经产生了 tool_calls：仍然执行完这一批工具，
            // 让 history/session 以合法的 tool 结果收尾，避免悬空 tool_calls 污染下一轮请求。
            if (step >= stepLimit) limitReached = true;

            for (const call of toolCalls) {
                const capabilityId = toolNameToCapability(call.name);
                yield {type: 'tool-start', toolCall: call, capability: capabilityId, step};

                const toolStartedAt = Date.now();
                const result = signal && signal.aborted
                    ? {ok: false, error: {code: ERROR_CODES.CANCELLED, message: '用户已停止生成'}}
                    : await this.executeToolCall(call, {
                        sessionId: session.id,
                        turnId: turn.id,
                        repeat,
                        repeatLimit,
                        baseRev: observedRevision,
                        signal
                    });
                sessionStats.toolMs += Math.max(0, Date.now() - toolStartedAt);
                if (result && Number.isInteger(result.revision)) {
                    observedRevision = result.revision;
                }

                const toolMessage = {
                    role: 'tool',
                    toolCallId: call.id,
                    toolName: call.name,
                    name: call.name,
                    content: serializeToolResult(result)
                };
                history.push(toolMessage);
                session.messages.push(toolMessage);

                const record = {
                    id: call.id,
                    name: call.name,
                    arguments: call.arguments,
                    capability: capabilityId,
                    ok: !!(result && result.ok),
                    error: result && result.error ? result.error : null,
                    revision: result && typeof result.revision === 'number' ? result.revision : null
                };
                toolCallsLog.push(record);
                yield {type: 'tool-result', toolCall: record, result, step};
                if (result && result.ui && typeof result.ui === 'object' && result.ui.type) {
                    yield {type: 'ui', ui: result.ui, toolCall: record, step};
                    // R40：功能卡片是最终输出，渲染出 feature-card 后不再进入下一步思考/追问
                    if (result.ui.type === 'feature-card') terminalUiCard = true;
                }
            }
            if (limitReached || terminalUiCard || (signal && signal.aborted)) break;
        }

        turn.status = failed ? 'failed' : 'completed';
        turn.endedAt = Date.now();
        turn.usage = totalUsage;
        turn.contextReport = lastBundle ? lastBundle.report : null;
        turn.toolCalls = toolCallsLog;
        if (limitReached) turn.limitReached = true;
        sessionStats.updatedAt = Date.now();
        session.stats = normalizeSessionStats(sessionStats);
        this.kernel.endTurn(session.id, turn.id, turn.status);
        session.updatedAt = Date.now();
        await this.persistSession(session.id);

        if (limitReached) {
            yield {
                type: 'notice',
                code: 'E_TOOL_LOOP_LIMIT',
                message: `已达到单轮工具循环上限（${stepLimit} 步），最后一步的工具结果已保留。发送「继续」可让 Agent 接着处理。`
            };
        }

        yield {
            type: 'done',
            usage: totalUsage,
            toolCalls: toolCallsLog,
            steps: stepsUsed,
            limitReached,
            stats: session.stats,
            ...(lastProvider ? {provider: lastProvider} : {}),
            ...(lastModel ? {model: lastModel} : {})
        };
    }
}

export const createAgentRuntime = options => new AgentRuntime(options);
