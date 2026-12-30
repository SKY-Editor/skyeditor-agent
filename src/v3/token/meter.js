/**
 * Token 计量与预算（R1）
 * ---------------------------------------------------------------------------
 * 记录粒度：每次模型请求。累计：任务 / 会话 / 当日。
 * 预算检查只做“阻断判断”，不负责裁剪上下文（ContextManager 负责）。
 * 估算校正：用最近 5 次“实测 / 估算”的中位数，限制在 0.5–2.0。
 * ---------------------------------------------------------------------------
 */

import {calculateCost} from './pricing.js';

export const TOKEN_USAGE_STORAGE_KEY = 'sky-agent-token-usage-v1';
const USAGE_STORAGE_VERSION = 1;

const EMPTY_USAGE = () => ({
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    cost: 0,
    currency: 'USD',
    requests: 0,
    pricedRequests: 0
});

const positiveNumber = value => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : 0;
};

/** 把存储/会话里的 usage 归一成 TokenMeter 内部结构（缺失字段按 0 处理） */
export const normalizeMeterUsage = source => {
    const src = source && typeof source === 'object' ? source : {};
    const inputTokens = positiveNumber(src.inputTokens);
    const outputTokens = positiveNumber(src.outputTokens);
    const totalTokens = positiveNumber(src.totalTokens) || (inputTokens + outputTokens);
    return {
        inputTokens,
        outputTokens,
        cachedTokens: positiveNumber(src.cachedTokens),
        totalTokens,
        cost: positiveNumber(src.cost),
        currency: typeof src.currency === 'string' && src.currency ? src.currency : 'USD',
        requests: Math.max(0, Math.round(positiveNumber(src.requests))),
        pricedRequests: Math.max(0, Math.round(positiveNumber(src.pricedRequests)))
    };
};

const addUsage = (target, source) => {
    target.inputTokens += source.inputTokens;
    target.outputTokens += source.outputTokens;
    target.cachedTokens += source.cachedTokens;
    target.totalTokens += source.inputTokens + source.outputTokens;
    target.cost += source.cost;
    target.requests += 1;
    if (source.priced) target.pricedRequests += 1;
    if (source.currency) target.currency = source.currency;
};

const dayKey = date => {
    const pad = value => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const median = values => {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 0
        ? (sorted[middle - 1] + sorted[middle]) / 2
        : sorted[middle];
};

export class TokenMeter {
    /**
     * @param {object} [options]
     * @param {object} [options.limits] {task, session, day, turnRatio}
     * @param {object} [options.pricing] createPricingTable 的结果
     * @param {() => Date} [options.now]
     * @param {Storage|null} [options.storage] 传入后把任务/会话/今日/byModel 用量持久化（刷新不重置）
     * @param {string} [options.storageKey]
     */
    constructor({limits = {}, pricing = null, now = () => new Date(), storage = null, storageKey = TOKEN_USAGE_STORAGE_KEY} = {}) {
        this.limits = {
            task: limits.task === undefined ? 200000 : limits.task,
            session: limits.session === undefined ? 1000000 : limits.session,
            day: limits.day === undefined ? 2000000 : limits.day,
            turnRatio: limits.turnRatio === undefined ? 0.6 : limits.turnRatio
        };
        this.pricing = pricing;
        this.now = now;
        this.storage = storage || null;
        this.storageKey = storageKey;
        this.activeSessionId = '';
        this.task = EMPTY_USAGE();
        this.session = EMPTY_USAGE();
        this.day = EMPTY_USAGE();
        this.dayKey = dayKey(now());
        this.byModel = new Map();
        this.daily = {};
        this.samples = [];
        this.loadPersisted();
    }

    /** 从本地存储恢复用量；损坏/版本不符时静默回到零值，不影响对话 */
    loadPersisted() {
        if (!this.storage) return;
        try {
            const raw = this.storage.getItem(this.storageKey);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (!parsed || parsed.version !== USAGE_STORAGE_VERSION) return;
            this.task = normalizeMeterUsage(parsed.task);
            this.session = normalizeMeterUsage(parsed.session);
            this.day = normalizeMeterUsage(parsed.day);
            if (typeof parsed.dayKey === 'string' && parsed.dayKey) this.dayKey = parsed.dayKey;
            const models = parsed.byModel && typeof parsed.byModel === 'object' ? parsed.byModel : {};
            this.byModel = new Map(Object.entries(models).map(([model, usage]) => [model, normalizeMeterUsage(usage)]));
            this.daily = {};
            if (parsed.daily && typeof parsed.daily === 'object') {
                Object.keys(parsed.daily).forEach(date => {
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
                    const source = parsed.daily[date];
                    if (!source || typeof source !== 'object') return;
                    const dayModels = {};
                    const rawModels = source.models && typeof source.models === 'object' ? source.models : {};
                    Object.keys(rawModels).forEach(model => {
                        dayModels[model] = normalizeMeterUsage(rawModels[model]);
                    });
                    this.daily[date] = { ...normalizeMeterUsage(source), models: dayModels };
                });
            }
            const todayHasData = this.day.totalTokens > 0 || this.day.requests > 0;
            if (!this.daily[this.dayKey] && todayHasData) {
                // 旧版本只保存 day/byModel，没有每日历史：把今日已有数据迁入 daily[today]
                const migratedModels = {};
                this.byModel.forEach((usage, model) => { migratedModels[model] = {...usage}; });
                this.daily[this.dayKey] = { ...normalizeMeterUsage(this.day), models: migratedModels };
            }
            this.samples = Array.isArray(parsed.samples)
                ? parsed.samples
                    .filter(sample => sample && Number.isFinite(Number(sample.estimated)) && Number.isFinite(Number(sample.actual)) && Number.isFinite(Number(sample.ratio)))
                    .slice(-20)
                : [];
            if (typeof parsed.activeSessionId === 'string') this.activeSessionId = parsed.activeSessionId;
            this.rollDayIfNeeded();
        } catch (error) {
            // 存储损坏：保留零值继续工作
        }
    }

    /** 把当前用量写回本地存储（失败仅降级为本次内存态） */
    persist() {
        if (!this.storage) return false;
        try {
            const byModel = {};
            this.byModel.forEach((usage, model) => { byModel[model] = usage; });
            const daily = {};
            Object.keys(this.daily).forEach(date => {
                const bucket = this.daily[date];
                if (!bucket) return;
                const models = {};
                Object.keys(bucket.models || {}).forEach(model => { models[model] = bucket.models[model]; });
                daily[date] = { ...normalizeMeterUsage(bucket), models };
            });
            this.storage.setItem(this.storageKey, JSON.stringify({
                version: USAGE_STORAGE_VERSION,
                savedAt: Date.now(),
                activeSessionId: this.activeSessionId || '',
                task: this.task,
                session: this.session,
                day: this.day,
                dayKey: this.dayKey,
                byModel,
                daily,
                samples: this.samples.slice(-20)
            }));
            return true;
        } catch (error) {
            return false;
        }
    }

    rollDayIfNeeded() {
        const current = dayKey(this.now());
        if (current !== this.dayKey) {
            this.dayKey = current;
            this.day = EMPTY_USAGE();
            this.persist();
        }
    }

    /**
     * 记录一次真实 usage
     * @param {object} usage
     * @param {string} [usage.model]
     * @param {number} usage.inputTokens
     * @param {number} usage.outputTokens
     * @param {number} [usage.cachedTokens]
     * @param {number} [usage.estimatedInput]
     * @returns {object} 本次记录（含成本）
     */
    record({model = 'unknown', inputTokens = 0, outputTokens = 0, cachedTokens = 0, estimatedInput} = {}) {
        this.rollDayIfNeeded();
        const pricing = this.pricing ? this.pricing.get(model) : null;
        const costInfo = calculateCost({pricing, inputTokens, outputTokens, cachedTokens});
        const entry = {
            model,
            inputTokens: Math.max(0, Math.round(inputTokens)),
            outputTokens: Math.max(0, Math.round(outputTokens)),
            cachedTokens: Math.max(0, Math.round(cachedTokens)),
            totalTokens: Math.max(0, Math.round(inputTokens + outputTokens)),
            cost: costInfo.cost,
            currency: costInfo.currency,
            priced: costInfo.priced
        };
        addUsage(this.task, entry);
        addUsage(this.session, entry);
        addUsage(this.day, entry);

        if (!this.byModel.has(model)) this.byModel.set(model, EMPTY_USAGE());
        addUsage(this.byModel.get(model), entry);

        if (!this.daily[this.dayKey]) this.daily[this.dayKey] = { ...EMPTY_USAGE(), models: {} };
        const todayBucket = this.daily[this.dayKey];
        addUsage(todayBucket, entry);
        if (!todayBucket.models[model]) todayBucket.models[model] = EMPTY_USAGE();
        addUsage(todayBucket.models[model], entry);

        if (Number.isFinite(estimatedInput) && estimatedInput > 0 && entry.inputTokens > 0) {
            this.samples.push({
                estimated: estimatedInput,
                actual: entry.inputTokens,
                ratio: entry.inputTokens / estimatedInput
            });
            if (this.samples.length > 20) this.samples.shift();
        }
        this.persist();
        return entry;
    }

    /**
     * 估算校正系数（最近 5 次中位数，限制 0.5–2.0）
     * @returns {number}
     */
    getCorrectionFactor() {
        const recent = this.samples.slice(-5).map(sample => sample.ratio);
        const value = median(recent);
        if (!Number.isFinite(value)) return 1;
        return Math.min(2, Math.max(0.5, value));
    }

    /**
     * 用真实样本校正估算值
     * @param {number} estimated
     * @returns {number}
     */
    correctEstimate(estimated) {
        if (!Number.isFinite(estimated) || estimated <= 0) return 0;
        return Math.ceil(estimated * this.getCorrectionFactor());
    }

    /**
     * 预算检查
     * @param {object} options
     * @param {number} options.contextWindow
     * @param {number} options.estimatedInput
     * @param {number} options.maxOutput
     * @returns {{ok: boolean, reason?: string, scope?: string, used?: number, limit?: number, remaining?: number}}
     */
    check({contextWindow, estimatedInput, maxOutput}) {
        this.rollDayIfNeeded();
        const input = Math.max(0, estimatedInput || 0);
        const output = Math.max(0, maxOutput || 0);
        const turnLimit = Math.floor(Math.max(0, contextWindow || 0) * this.limits.turnRatio);
        if (turnLimit > 0 && input + output > turnLimit) {
            return {
                ok: false,
                reason: 'E_TOKEN_BUDGET_EXCEEDED',
                scope: 'turn',
                used: input + output,
                limit: turnLimit,
                remaining: Math.max(0, turnLimit - input - output)
            };
        }
        const scopes = ['task', 'session', 'day'];
        for (const scope of scopes) {
            const limit = this.limits[scope];
            if (!limit || limit <= 0) continue;
            const used = this[scope].totalTokens + input + output;
            if (used > limit) {
                return {
                    ok: false,
                    reason: 'E_TOKEN_BUDGET_EXCEEDED',
                    scope,
                    used,
                    limit,
                    remaining: Math.max(0, limit - used)
                };
            }
        }
        return {ok: true};
    }

    getTaskUsage() {
        return {...this.task};
    }

    /**
     * 切换当前活跃会话：本会话用量跟随会话保存的 usage，新会话从 0 开始。
     * @param {string} sessionId
     * @param {object|null} [usage]
     */
    setActiveSession(sessionId, usage = null) {
        this.activeSessionId = sessionId ? String(sessionId) : '';
        this.session = usage ? normalizeMeterUsage(usage) : EMPTY_USAGE();
        this.persist();
        return this.getSessionUsage();
    }

    /**
     * 读取本会话用量；传 sessionId 且不是当前活跃会话时返回 null，
     * 避免后台保存其它会话时把当前会话用量覆盖到别的会话上。
     */
    getSessionUsage(sessionId) {
        if (sessionId && String(sessionId) !== this.activeSessionId) return null;
        return {...this.session};
    }

    getDayUsage() {
        this.rollDayIfNeeded();
        return {...this.day};
    }

    getByModel() {
        const output = {};
        this.byModel.forEach((usage, model) => {
            output[model] = {...usage};
        });
        return output;
    }

    /** 读取按天累计的用量历史（含按模型拆分），按日期升序；用于用量查询与趋势图 */
    getDailyUsage() {
        this.rollDayIfNeeded();
        return Object.keys(this.daily).sort().map(date => {
            const bucket = this.daily[date];
            const models = {};
            Object.keys(bucket.models || {}).forEach(model => {
                models[model] = {...bucket.models[model]};
            });
            return { ...normalizeMeterUsage(bucket), date, models };
        });
    }

    resetTask() {
        this.task = EMPTY_USAGE();
        this.persist();
    }

    resetSession() {
        this.session = EMPTY_USAGE();
        this.persist();
    }

    resetDay() {
        this.day = EMPTY_USAGE();
        this.dayKey = dayKey(this.now());
        delete this.daily[this.dayKey];
        this.persist();
    }
}

export const createTokenMeter = options => new TokenMeter(options);
