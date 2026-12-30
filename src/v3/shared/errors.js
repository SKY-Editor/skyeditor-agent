/**
 * Agent v3 统一错误码
 *
 * 约定：
 *   - 能力失败一律抛 AgentError，由 CapabilityRegistry 捕获并转成
 *     CapabilityResult.error，不把原始异常抛给模型或 UI。
 *   - code 用 E_* 前缀，稳定、可被模型与 UI 判断；message 给人看。
 *   - details 只放可序列化的上下文，禁止密钥、完整堆栈。
 */

export const ERROR_CODES = Object.freeze({
    CAPABILITY_NOT_FOUND: 'E_CAPABILITY_NOT_FOUND',
    INPUT_INVALID: 'E_INPUT_INVALID',
    OUTPUT_INVALID: 'E_OUTPUT_INVALID',
    CONFIRM_REQUIRED: 'E_CONFIRM_REQUIRED',
    PERMISSION_DENIED: 'E_PERMISSION_DENIED',
    CONFLICT: 'E_CONFLICT',
    HOST_UNAVAILABLE: 'E_HOST_UNAVAILABLE',
    UPSTREAM_UNAVAILABLE: 'E_UPSTREAM_UNAVAILABLE',
    NOT_SUPPORTED: 'E_NOT_SUPPORTED',
    CANCELLED: 'E_CANCELLED',
    MODEL_NOT_CONFIGURED: 'E_MODEL_NOT_CONFIGURED',
    MODEL_REQUEST_FAILED: 'E_MODEL_REQUEST_FAILED',
    MODEL_STREAM_FAILED: 'E_MODEL_STREAM_FAILED',
    MODEL_AUTH: 'E_MODEL_AUTH',
    MODEL_RATE_LIMIT: 'E_MODEL_RATE_LIMIT',
    MODEL_CONTEXT_TOO_LONG: 'E_MODEL_CONTEXT_TOO_LONG',
    TOKEN_BUDGET_EXCEEDED: 'E_TOKEN_BUDGET_EXCEEDED',
    TARGET_NOT_FOUND: 'E_TARGET_NOT_FOUND',
    SOURCE_INVALID: 'E_SOURCE_INVALID',
    SOURCE_TOO_LARGE: 'E_SOURCE_TOO_LARGE',
    SOURCE_DANGLING_REF: 'E_SOURCE_DANGLING_REF',
    NO_UNDO_SNAPSHOT: 'E_NO_UNDO_SNAPSHOT',
    PATH_NOT_FOUND: 'E_PATH_NOT_FOUND',
    NOT_A_FILE: 'E_NOT_A_FILE',
    UI_INVALID: 'E_UI_INVALID',
    UI_COMPONENT_NOT_FOUND: 'E_UI_COMPONENT_NOT_FOUND',
    UI_ACTION_NOT_FOUND: 'E_UI_ACTION_NOT_FOUND',
    EDITOR_ACTION_NOT_FOUND: 'E_EDITOR_ACTION_NOT_FOUND',
    EDITOR_ACTION_FAILED: 'E_EDITOR_ACTION_FAILED',
    INTERNAL: 'E_INTERNAL'
});

export class AgentError extends Error {
    /**
     * @param {string} code ERROR_CODES 中的值
     * @param {string} message 面向用户的说明
     * @param {object} [details] 可序列化上下文（能力 id、字段名、baseRev 等）
     */
    constructor(code, message, details = null) {
        super(message || code);
        this.name = 'AgentError';
        this.code = code || ERROR_CODES.INTERNAL;
        this.details = details;
    }

    toJSON() {
        return {
            code: this.code,
            message: this.message,
            ...(this.details ? {details: this.details} : {})
        };
    }
}

export const isAgentError = error => (
    error instanceof AgentError ||
    Boolean(error && error.name === 'AgentError' && typeof error.code === 'string')
);
