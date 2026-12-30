/**
 * Capability Registry —— AI 与编辑器之间的唯一能力入口
 *
 * 职责：
 *   - 注册 / 查找能力，按域过滤；内部能力（internal）默认不暴露给模型。
 *   - 调用前校验输入 schema、风险确认、修订号；调用后校验输出、发事件、记账。
 *   - 把 handler 抛出的任何异常收敛成 CapabilityResult.error，不让异常穿透到
 *     工具循环或 UI。
 *
 * 不负责：
 *   - 真实编辑器读写（由 HostAdapter / 能力实现负责）。
 *   - 模型工具循环（Tool Runtime，R3）。
 *   - 事务快照（R3）。
 */

import {AgentError, ERROR_CODES, isAgentError} from '../shared/errors.js';
import {
    assertCapabilityDescriptor,
    normalizeCapabilityResult
} from '../shared/types.js';
import {validateSchema} from '../shared/schema.js';

const TOOL_NAME_SEPARATOR = '__';

export class CapabilityRegistry {
    /**
     * @param {object} [options]
     * @param {import('./revision.js').RevisionTracker} [options.revisionTracker]
     * @param {import('../core/eventBus.js').EventBus} [options.eventBus]
     * @param {(request: object) => Promise<boolean>} [options.confirm] 全局确认回调
     * @param {(entry: object) => void} [options.audit] 审计回调
     */
    constructor({revisionTracker, eventBus, confirm, audit} = {}) {
        this.capabilities = new Map();
        this.revisionTracker = revisionTracker || null;
        this.eventBus = eventBus || null;
        this.confirm = typeof confirm === 'function' ? confirm : null;
        this.audit = typeof audit === 'function' ? audit : null;
    }

    /**
     * 注册能力；重复 id 默认报错，replace=true 时覆盖（热更新/测试用）
     * @param {import('../shared/types.js').CapabilityDescriptor} descriptor
     * @param {{replace?: boolean}} [options]
     * @returns {import('../shared/types.js').CapabilityDescriptor}
     */
    register(descriptor, {replace = false} = {}) {
        assertCapabilityDescriptor(descriptor);
        if (this.capabilities.has(descriptor.id) && !replace) {
            throw new AgentError(ERROR_CODES.INTERNAL, `能力重复注册：${descriptor.id}`, {
                capability: descriptor.id
            });
        }
        this.capabilities.set(descriptor.id, descriptor);
        return descriptor;
    }

    /**
     * 批量注册
     * @param {Array<import('../shared/types.js').CapabilityDescriptor>} descriptors
     */
    registerAll(descriptors = []) {
        descriptors.forEach(descriptor => this.register(descriptor));
        return this;
    }

    /**
     * 取消注册能力（R46：插件停用 / 卸载后移除其工具；不存在时返回 false）
     * @param {string} id
     */
    unregister(id) {
        return this.capabilities.delete(id);
    }

    /** @param {string} id */
    get(id) {
        return this.capabilities.get(id) || null;
    }

    /**
     * 列出能力
     * @param {{domain?: string, includeInternal?: boolean, risk?: string}} [filter]
     * @returns {Array<import('../shared/types.js').CapabilityDescriptor>}
     */
    list({domain, includeInternal = false, risk} = {}) {
        return Array.from(this.capabilities.values()).filter(descriptor => {
            if (!includeInternal && descriptor.internal) return false;
            if (domain && descriptor.domain !== domain) return false;
            if (risk && descriptor.risk !== risk) return false;
            return true;
        });
    }

    /**
     * 生成给模型的工具 schema（单次只暴露相关域，避免塞满上下文）
     * @param {{domains?: string[], includeInternal?: boolean}} [options]
     * @returns {Array<{name: string, description: string, inputSchema: object, capabilityId: string}>}
     */
    toToolSchemas({domains, includeInternal = false} = {}) {
        const allowed = Array.isArray(domains) && domains.length ? new Set(domains) : null;
        return this.list({includeInternal})
            .filter(descriptor => !allowed || allowed.has(descriptor.domain))
            .map(descriptor => ({
                name: descriptor.id.replace(/\./g, TOOL_NAME_SEPARATOR),
                description: `[${descriptor.domain}] ${descriptor.description}`,
                inputSchema: descriptor.inputSchema,
                capabilityId: descriptor.id
            }));
    }

    /**
     * 模型工具名 → 能力 id
     * @param {string} toolName
     * @returns {string|null}
     */
    resolveToolName(toolName) {
        if (!toolName) return null;
        if (this.capabilities.has(toolName)) return toolName;
        const id = String(toolName).split(TOOL_NAME_SEPARATOR).join('.');
        return this.capabilities.has(id) ? id : null;
    }

    /**
     * 调用能力
     * @param {import('../shared/types.js').CapabilityCall} call
     * @param {import('../shared/types.js').CapabilityContext} context
     * @returns {Promise<import('../shared/types.js').CapabilityResult>}
     */
    async invoke(call, context = {}) {
        const startedAt = Date.now();
        const callId = (call && call.id) || `call_${startedAt}`;
        const capabilityId = call && (call.capability || call.capabilityId);
        const descriptor = this.capabilities.get(capabilityId);
        const auditEntry = {
            callId,
            capability: capabilityId || '',
            risk: descriptor ? descriptor.risk : 'unknown',
            sessionId: context.sessionId || '',
            turnId: context.turnId || '',
            transactionId: context.transactionId || '',
            startedAt
        };

        const finish = result => {
            auditEntry.ok = result.ok;
            auditEntry.code = result.error ? result.error.code : '';
            auditEntry.durationMs = Date.now() - startedAt;
            auditEntry.revision = result.revision;
            if (this.audit) {
                try {
                    this.audit(auditEntry);
                } catch (error) {
                    // 审计失败不影响调用结果
                }
            }
            return result;
        };

        if (!descriptor) {
            return finish({
                ok: false,
                error: {
                    code: ERROR_CODES.CAPABILITY_NOT_FOUND,
                    message: `没有注册能力：${capabilityId || '(空)'}`
                }
            });
        }

        const input = (call && call.input) || {};
        const inputCheck = validateSchema(input, descriptor.inputSchema);
        if (!inputCheck.valid) {
            return finish({
                ok: false,
                error: {
                    code: ERROR_CODES.INPUT_INVALID,
                    message: inputCheck.errors.join('；'),
                    details: {capability: descriptor.id, errors: inputCheck.errors}
                }
            });
        }

        if (context.signal && context.signal.aborted) {
            return finish({
                ok: false,
                error: {code: ERROR_CODES.CANCELLED, message: '操作已取消'}
            });
        }

        const needsConfirm = descriptor.requiresConfirm ||
            descriptor.risk === 'destructive' ||
            descriptor.risk === 'external';
        if (needsConfirm) {
            const confirm = context.confirm || this.confirm;
            if (typeof confirm !== 'function') {
                return finish({
                    ok: false,
                    error: {
                        code: ERROR_CODES.CONFIRM_REQUIRED,
                        message: `能力 ${descriptor.id} 需要用户确认，但当前没有确认入口`,
                        details: {capability: descriptor.id, risk: descriptor.risk}
                    }
                });
            }
            let approved = false;
            try {
                approved = await confirm({
                    capability: descriptor.id,
                    input,
                    risk: descriptor.risk,
                    title: descriptor.title,
                    reason: descriptor.description
                });
            } catch (error) {
                return finish({
                    ok: false,
                    error: {
                        code: ERROR_CODES.CANCELLED,
                        message: '确认流程失败或被取消',
                        details: {capability: descriptor.id}
                    }
                });
            }
            if (!approved) {
                return finish({
                    ok: false,
                    error: {
                        code: ERROR_CODES.CANCELLED,
                        message: '用户拒绝了该操作',
                        details: {capability: descriptor.id}
                    }
                });
            }
        }

        // 写操作必须有 baseRev，且与当前 revision 一致。
        // R34：utility.* 的写能力（计数器）只修改自身独立存储，不参与 Scratch 项目修订号；
        // R46：plugin.* 由第三方插件在宿主侧执行，同样不参与 Scratch 项目修订号。
        // 因此都不要求 baseRev，也不会因编辑器改动产生写冲突。
        const affectsProjectRevision = descriptor.domain !== 'utility' && descriptor.domain !== 'plugin' && descriptor.risk !== 'read';
        if (affectsProjectRevision && this.revisionTracker) {
            try {
                this.revisionTracker.assertCurrent(context.baseRev, descriptor.id);
            } catch (error) {
                return finish({
                    ok: false,
                    error: isAgentError(error) ? error.toJSON() : {
                        code: ERROR_CODES.CONFLICT,
                        message: error.message
                    }
                });
            }
        }

        let rawResult;
        try {
            rawResult = await descriptor.handler(input, {
                ...context,
                capability: descriptor,
                callId
            });
        } catch (error) {
            if (context.signal && context.signal.aborted) {
                return finish({
                    ok: false,
                    error: {code: ERROR_CODES.CANCELLED, message: '操作已取消'}
                });
            }
            if (isAgentError(error)) {
                return finish({ok: false, error: error.toJSON()});
            }
            return finish({
                ok: false,
                error: {
                    code: ERROR_CODES.INTERNAL,
                    message: error && error.message ? error.message : String(error),
                    details: {capability: descriptor.id}
                }
            });
        }

        const result = normalizeCapabilityResult(rawResult);

        if (result.ok && descriptor.outputSchema) {
            const outputCheck = validateSchema(result.data, descriptor.outputSchema);
            if (!outputCheck.valid) {
                return finish({
                    ok: false,
                    error: {
                        code: ERROR_CODES.OUTPUT_INVALID,
                        message: `能力输出不符合 schema：${outputCheck.errors.join('；')}`,
                        details: {capability: descriptor.id, errors: outputCheck.errors}
                    }
                });
            }
        }

        // 写成功后才推进 revision；读操作与 utility.* 只回报当前版本，不改变项目修订号。
        if (result.ok) {
            if (affectsProjectRevision && this.revisionTracker) {
                result.revision = this.revisionTracker.bump(descriptor.id);
                // R5：修订号变化广播事件，多窗口通道监听它同步 revision
                if (this.eventBus) {
                    this.eventBus.emit('revision.changed', {
                        capability: descriptor.id,
                        callId,
                        sessionId: context.sessionId || '',
                        turnId: context.turnId || '',
                        revision: result.revision
                    });
                }
            } else if (this.revisionTracker && result.revision === undefined) {
                result.revision = this.revisionTracker.get();
            }
        }

        const events = Array.isArray(result.events) ? result.events : (descriptor.events || []);
        if (result.ok && events.length && this.eventBus) {
            events.forEach(event => {
                this.eventBus.emit(event, {
                    capability: descriptor.id,
                    callId,
                    sessionId: context.sessionId || '',
                    turnId: context.turnId || '',
                    revision: result.revision
                });
            });
        }

        return finish(result);
    }
}

export const createCapabilityRegistry = options => new CapabilityRegistry(options);
