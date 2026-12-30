/**
 * Agent v3 事件总线
 *
 * 用途：
 *   - 能力执行后广播 `project.changed` / `runtime.state` 等事件，
 *     驱动上下文失效、文件树刷新、生成式 UI 更新。
 *   - 多窗口通过同一份事件名同步（Electron 侧再由 IPC 转发）。
 *
 * 约定：
 *   - 监听器异常不允许打断其它监听器，也不允许冒泡到能力调用链。
 *   - emit 是同步的；需要异步的消费者自己排队。
 *   - 保留最近 200 条事件，供上下文与审计读取，不做持久化。
 */

const MAX_HISTORY = 200;

export class EventBus {
    constructor() {
        this.listeners = new Map();
        this.history = [];
    }

    /**
     * 订阅事件；返回取消函数
     * @param {string} event 事件名，`*` 表示全部
     * @param {(payload: object, event: string) => void} listener
     * @returns {() => void}
     */
    on(event, listener) {
        if (typeof listener !== 'function') {
            throw new Error('EventBus.on: listener 必须是函数');
        }
        const key = event || '*';
        if (!this.listeners.has(key)) this.listeners.set(key, new Set());
        this.listeners.get(key).add(listener);
        return () => this.off(key, listener);
    }

    /**
     * 只订阅一次
     * @param {string} event
     * @param {(payload: object, event: string) => void} listener
     * @returns {() => void}
     */
    once(event, listener) {
        const unsubscribe = this.on(event, (payload, name) => {
            unsubscribe();
            listener(payload, name);
        });
        return unsubscribe;
    }

    off(event, listener) {
        const key = event || '*';
        const bucket = this.listeners.get(key);
        if (!bucket) return;
        bucket.delete(listener);
        if (bucket.size === 0) this.listeners.delete(key);
    }

    /**
     * 广播事件
     * @param {string} event
     * @param {object} [payload]
     */
    emit(event, payload = {}) {
        if (!event) return;
        const record = {
            event,
            payload,
            at: Date.now()
        };
        this.history.push(record);
        if (this.history.length > MAX_HISTORY) {
            this.history.splice(0, this.history.length - MAX_HISTORY);
        }

        const deliver = (listener) => {
            try {
                listener(payload, event);
            } catch (error) {
                // 监听器自身的问题不能影响能力结果；留一条控制台记录便于排查。
                if (typeof console !== 'undefined' && console.error) {
                    console.error(`[agent.events] 监听 ${event} 失败:`, error);
                }
            }
        };

        const exact = this.listeners.get(event);
        if (exact) Array.from(exact).forEach(deliver);
        const wildcard = this.listeners.get('*');
        if (wildcard) Array.from(wildcard).forEach(deliver);
    }

    /**
     * 读取最近事件（可按前缀过滤）
     * @param {string} [prefix] 如 `project.`
     * @returns {Array<{event: string, payload: object, at: number}>}
     */
    recent(prefix = '') {
        if (!prefix) return this.history.slice();
        return this.history.filter(item => item.event.startsWith(prefix));
    }

    clear() {
        this.listeners.clear();
        this.history = [];
    }
}

export const createEventBus = () => new EventBus();
