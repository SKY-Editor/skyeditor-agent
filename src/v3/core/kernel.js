/**
 * Agent Kernel（R0 最小版）
 *
 * 现在只做三件事：
 *   1. 组装 Host / EventBus / RevisionTracker / CapabilityRegistry。
 *   2. 管理会话与轮次标识（sessionId / turnId），供能力上下文与审计使用。
 *   3. 暴露 invoke / listTools，作为后续 Tool Runtime 与模型网关的挂载点。
 *
 * 模型循环、上下文组装、Token 预算在 R1 / R2 接入，本文件不提前实现。
 */

import {EventBus} from './eventBus.js';
import {ERROR_CODES} from '../shared/errors.js';
import {CapabilityRegistry} from '../editor/registry.js';
import {RevisionTracker} from '../editor/revision.js';
import {createStubHost} from '../host/hostContract.js';
import {registerReadOnlyCapabilities} from '../editor/capabilities/index.js';
import {evaluatePermission} from '../shared/permissions.js';

let sessionSeq = 0;
let turnSeq = 0;

const nextId = prefix => `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export class AgentKernel {
    /**
     * @param {object} [options]
     * @param {object} [options.host] HostAdapter
     * @param {EventBus} [options.eventBus]
     * @param {CapabilityRegistry} [options.registry]
     * @param {RevisionTracker} [options.revisionTracker]
     * @param {(request: object) => Promise<boolean>} [options.confirm]
     * @param {(entry: object) => void} [options.audit]
     */
    constructor({host, eventBus, registry, revisionTracker, confirm, audit, policyResolver} = {}) {
        this.host = host || createStubHost();
        // 已有 registry 时复用它内部的 eventBus / revisionTracker，避免两套状态。
        this.eventBus = eventBus || (registry && registry.eventBus) || new EventBus();
        this.revisionTracker = revisionTracker ||
            (registry && registry.revisionTracker) ||
            new RevisionTracker(0);
        this.registry = registry || new CapabilityRegistry({
            revisionTracker: this.revisionTracker,
            eventBus: this.eventBus,
            confirm,
            audit
        });
        if (!registry) {
            registerReadOnlyCapabilities(this.registry);
        }
        this.sessions = new Map();
        this.confirm = typeof confirm === 'function' ? confirm : null;
        this.audit = typeof audit === 'function' ? audit : null;
        this.policyResolver = typeof policyResolver === 'function' ? policyResolver : null;
    }

    /**
     * 设置会话权限策略解析器：({sessionId, capability}) => policy | null
     * policy 由 shared/permissions.js 的 createPermissionPolicy 生成；返回 null 表示不启用门禁。
     */
    setPolicyResolver(resolver) {
        this.policyResolver = typeof resolver === 'function' ? resolver : null;
    }

    resolvePolicy(sessionId, capability) {
        if (!this.policyResolver || !sessionId) return null;
        try {
            return this.policyResolver({sessionId, capability}) || null;
        } catch (error) {
            return null;
        }
    }

    /**
     * 新建会话
     * @param {{id?: string, title?: string, projectId?: string}} [options]
     * @returns {{id: string, title: string, projectId: string, createdAt: number, turns: Array<object>}}
     */
    createSession({id, title = '', projectId = ''} = {}) {
        const session = {
            id: id || nextId(`session${++sessionSeq}`),
            title,
            projectId,
            createdAt: Date.now(),
            turns: [],
            messages: []
        };
        this.sessions.set(session.id, session);
        return session;
    }

    /** @param {string} sessionId */
    getSession(sessionId) {
        return this.sessions.get(sessionId) || null;
    }

    /**
     * 开始一轮对话（只建记录，不跑模型）
     * @param {string} sessionId
     * @param {{goal?: string}} [options]
     * @returns {{id: string, sessionId: string, goal: string, status: string, startedAt: number}}
     */
    beginTurn(sessionId, {goal = ''} = {}) {
        const session = this.sessions.get(sessionId);
        if (!session) {
            throw new Error(`会话不存在：${sessionId}`);
        }
        const turn = {
            id: nextId(`turn${++turnSeq}`),
            sessionId,
            goal,
            status: 'running',
            startedAt: Date.now()
        };
        session.turns.push(turn);
        return turn;
    }

    /**
     * 结束一轮对话
     * @param {string} sessionId
     * @param {string} turnId
     * @param {'completed'|'cancelled'|'failed'} [status]
     */
    endTurn(sessionId, turnId, status = 'completed') {
        const session = this.sessions.get(sessionId);
        if (!session) return null;
        const turn = session.turns.find(item => item.id === turnId);
        if (turn) {
            turn.status = status;
            turn.endedAt = Date.now();
        }
        return turn || null;
    }

    /**
     * 调用能力（会话 / 轮次 / 宿主由 Kernel 自动补齐）
     * @param {string} capability
     * @param {object} input
     * @param {{sessionId?: string, turnId?: string, baseRev?: number, transactionId?: string, signal?: AbortSignal, confirm?: Function, toolCallId?: string}} [options]
     */
    invoke(capability, input, options = {}) {
        const sessionId = options.sessionId || '';
        // R8：权限门禁（会话所属 Agent 项目绑定 + 权限模式 + 当前激活 Scratch 项目）。
        // 在能力参数校验/确认/修订号检查之前拦截，拒绝时不修改任何状态。
        const policy = this.resolvePolicy(sessionId, capability);
        if (policy) {
            const descriptor = this.registry.get(capability) || {id: capability};
            const decision = evaluatePermission(policy, descriptor);
            if (!decision.allowed) {
                return Promise.resolve({
                    ok: false,
                    error: {
                        code: ERROR_CODES.PERMISSION_DENIED,
                        message: decision.message || '当前权限不允许执行该操作',
                        details: {
                            capability,
                            mode: policy.mode || '',
                            workspaceProjectId: policy.workspaceProjectId || '',
                            boundScratchProject: policy.boundScratchProject || null
                        }
                    }
                });
            }
        }
        return this.registry.invoke(
            {
                id: nextId('call'),
                capability,
                input: input || {},
                transactionId: options.transactionId
            },
            {
                sessionId: options.sessionId || '',
                turnId: options.turnId || '',
                transactionId: options.transactionId,
                baseRev: options.baseRev,
                signal: options.signal,
                toolCallId: options.toolCallId || '',
                confirm: options.confirm || this.confirm || undefined,
                host: this.host,
                events: this.eventBus
            }
        );
    }

    /**
     * 当前可暴露给模型的工具 schema
     * @param {{domains?: string[], includeInternal?: boolean}} [options]
     */
    listTools(options) {
        const tools = this.registry.toToolSchemas(options);
        const sessionId = options && options.sessionId;
        if (!sessionId) return tools;
        const policy = this.resolvePolicy(sessionId);
        if (!policy) return tools;
        return tools.filter(tool => {
            const descriptor = this.registry.get(tool.capabilityId) || {id: tool.capabilityId};
            return evaluatePermission(policy, descriptor).allowed;
        });
    }

    /** 当前项目修订号 */
    getRevision() {
        return this.revisionTracker.get();
    }
}

export const createKernel = options => new AgentKernel(options);
