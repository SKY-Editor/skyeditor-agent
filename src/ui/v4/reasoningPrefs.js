/**
 * 推理等级选择偏好（Composer 当前档位）
 * 每模型记住用户上次选择的档位；空字符串表示显式关闭（不传推理参数）。
 */
export const REASONING_PREF_KEY = 'sky-agent-reasoning-levels-v1';

export function getModelReasoningLevels(model) {
    if (!model || !model.reasoning || !model.reasoning.enabled) return [];
    if (!Array.isArray(model.reasoning.levels)) return [];
    return model.reasoning.levels
        .filter(item => item && item.level && item.value != null && String(item.value).trim() !== '')
        .map(item => ({level: String(item.level), value: String(item.value).trim()}));
}

export function defaultReasoningLevel(levels) {
    if (!Array.isArray(levels) || levels.length === 0) return '';
    const high = levels.find(item => item.level === 'high');
    if (high) return high.level;
    return levels[levels.length - 1].level;
}

export function loadReasoningPrefs() {
    try {
        const raw = localStorage.getItem(REASONING_PREF_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const output = {};
        Object.keys(parsed).forEach(key => {
            if (typeof parsed[key] === 'string') output[key] = parsed[key];
        });
        return output;
    } catch (error) {
        return {};
    }
}

export function saveReasoningPrefs(prefs) {
    try {
        const output = {};
        Object.keys(prefs || {}).forEach(key => {
            if (typeof prefs[key] === 'string') output[key] = prefs[key];
        });
        localStorage.setItem(REASONING_PREF_KEY, JSON.stringify(output));
        return true;
    } catch (error) {
        return false;
    }
}

/**
 * 解析某模型本次应使用的推理档位
 * @param {Array<{level:string,value:string}>} levels
 * @param {object} prefs
 * @param {string} modelRef
 * @param {string|undefined} explicitLevel undefined=按偏好/默认；''=显式关闭
 */
export function selectReasoningLevel(levels, prefs, modelRef, explicitLevel) {
    if (!Array.isArray(levels) || levels.length === 0) return {level: '', value: ''};
    let level = explicitLevel;
    if (level === undefined) {
        if (prefs && Object.prototype.hasOwnProperty.call(prefs, modelRef)) level = prefs[modelRef];
        else level = defaultReasoningLevel(levels);
    }
    if (level === '' || level == null || level === 'none') return {level: '', value: ''};
    const found = levels.find(item => item.level === level)
        || levels.find(item => item.level === defaultReasoningLevel(levels))
        || levels[0];
    return {level: found ? found.level : '', value: found ? found.value : ''};
}

export default {
    REASONING_PREF_KEY,
    getModelReasoningLevels,
    defaultReasoningLevel,
    loadReasoningPrefs,
    saveReasoningPrefs,
    selectReasoningLevel
};