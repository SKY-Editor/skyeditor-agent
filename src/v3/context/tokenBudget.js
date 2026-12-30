/**
 * 上下文预算（R1）
 * ---------------------------------------------------------------------------
 * 预算按模型上下文窗口切分：
 *   inputBudget = contextWindow - maxOutput - reserve
 * 再按 L0–L5 比例分配给各层。裁剪顺序：
 *   L3 从最旧开始丢；L4/L5 从最旧开始丢；L1/L2 从尾部（低优先级条目）丢。
 * pinned 条目不丢，即使超预算也保留并报告。
 * ---------------------------------------------------------------------------
 */

export const CONTEXT_LAYERS = ['L0', 'L1', 'L2', 'L3', 'L4', 'L5'];

export const DEFAULT_LAYER_RATIOS = {
    L0: 0.12,
    L1: 0.22,
    L2: 0.18,
    L3: 0.28,
    L4: 0.12,
    L5: 0.08
};

const normalizeRatios = ratios => {
    const merged = {...DEFAULT_LAYER_RATIOS, ...(ratios || {})};
    const total = CONTEXT_LAYERS.reduce((sum, layer) => sum + Math.max(0, merged[layer] || 0), 0);
    if (total <= 0) return {...DEFAULT_LAYER_RATIOS};
    const normalized = {};
    CONTEXT_LAYERS.forEach(layer => {
        normalized[layer] = Math.max(0, merged[layer] || 0) / total;
    });
    return normalized;
};

/**
 * @param {object} options
 * @param {number} options.contextWindow 模型上下文窗口
 * @param {number} [options.maxOutput] 最大输出 token
 * @param {number} [options.reserveRatio] 额外保留比例
 * @param {object} [options.ratios] 自定义层比例
 */
export const createTokenBudget = ({
    contextWindow,
    maxOutput = 4096,
    reserveRatio = 0.05,
    ratios
} = {}) => {
    if (!Number.isFinite(contextWindow) || contextWindow <= 0) {
        throw new Error('contextWindow 必须是正数');
    }
    if (!Number.isFinite(maxOutput) || maxOutput < 0 || maxOutput >= contextWindow) {
        throw new Error('maxOutput 必须小于 contextWindow');
    }
    const reserved = Math.ceil(contextWindow * Math.max(0, reserveRatio));
    const inputBudget = Math.max(0, contextWindow - maxOutput - reserved);
    const normalizedRatios = normalizeRatios(ratios);
    const layerBudgets = {};
    CONTEXT_LAYERS.forEach(layer => {
        layerBudgets[layer] = Math.floor(inputBudget * normalizedRatios[layer]);
    });

    /**
     * 按预算裁剪上下文项
     * @param {Array<object>} items
     * @returns {{accepted: Array<object>, dropped: Array<object>, totalTokens: number, inputBudget: number, byLayer: object, overBudget: boolean}}
     */
    const plan = items => {
        const list = Array.isArray(items) ? items : [];
        const accepted = [];
        const dropped = [];
        const byLayer = {};

        CONTEXT_LAYERS.forEach(layer => {
            const budget = layerBudgets[layer];
            const group = list.filter(item => item && item.layer === layer);
            const pinned = group.filter(item => item.pinned);
            const rest = group.filter(item => !item.pinned);
            let used = pinned.reduce((sum, item) => sum + (item.tokens || 0), 0);

            // pinned 无条件保留
            const kept = new Set(pinned);
            // L3 / L4 / L5 从最旧开始丢，其余层从尾部丢
            const dropOrder = layer === 'L3' || layer === 'L4' || layer === 'L5'
                ? rest
                : rest.slice().reverse();
            dropOrder.forEach(item => {
                const cost = item.tokens || 0;
                if (used + cost <= budget) {
                    kept.add(item);
                    used += cost;
                } else {
                    dropped.push(item);
                }
            });

            const layerAccepted = group.filter(item => kept.has(item));
            accepted.push(...layerAccepted);
            byLayer[layer] = {
                budget,
                used,
                accepted: layerAccepted.length,
                dropped: group.length - layerAccepted.length
            };
        });

        const totalTokens = accepted.reduce((sum, item) => sum + (item.tokens || 0), 0);
        return {
            accepted,
            dropped,
            totalTokens,
            inputBudget,
            byLayer,
            overBudget: totalTokens > inputBudget
        };
    };

    return {
        contextWindow,
        maxOutput,
        reserved,
        inputBudget,
        layerBudgets,
        ratios: normalizedRatios,
        plan
    };
};
