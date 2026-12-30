/**
 * 价格表与成本计算（R1）
 * ---------------------------------------------------------------------------
 * 不内置任何供应商的实时价格（会过期且容易误导）。默认表为空，
 * 由设置里的价格配置注入；没有价格时成本返回 0，并在结果里标记 priced=false。
 * ---------------------------------------------------------------------------
 */

/**
 * @typedef {object} ModelPricing
 * @property {number} input 每百万输入 token 单价
 * @property {number} output 每百万输出 token 单价
 * @property {number} [cached] 每百万缓存命中 token 单价
 * @property {string} currency 币种（CNY / USD）
 */

/**
 * @param {Record<string, ModelPricing>} [entries]
 */
export const createPricingTable = (entries = {}) => {
    const table = {...entries};
    return {
        get(model) {
            return table[model] || null;
        },
        set(model, pricing) {
            table[model] = pricing;
        },
        remove(model) {
            delete table[model];
        },
        list() {
            return {...table};
        }
    };
};

/**
 * 计算一次请求成本
 * @param {object} options
 * @param {ModelPricing|null} options.pricing
 * @param {number} options.inputTokens
 * @param {number} options.outputTokens
 * @param {number} [options.cachedTokens]
 * @returns {{cost: number, currency: string, priced: boolean}}
 */
export const calculateCost = ({pricing, inputTokens = 0, outputTokens = 0, cachedTokens = 0}) => {
    if (!pricing) return {cost: 0, currency: 'USD', priced: false};
    const inputPrice = Number(pricing.input) || 0;
    const outputPrice = Number(pricing.output) || 0;
    const cachedPrice = Number.isFinite(pricing.cached) ? Number(pricing.cached) : inputPrice;
    const billableInput = Math.max(0, inputTokens - Math.max(0, cachedTokens));
    const cost =
        (billableInput / 1e6) * inputPrice +
        (Math.max(0, cachedTokens) / 1e6) * cachedPrice +
        (Math.max(0, outputTokens) / 1e6) * outputPrice;
    return {
        cost,
        currency: pricing.currency || 'USD',
        priced: true
    };
};
