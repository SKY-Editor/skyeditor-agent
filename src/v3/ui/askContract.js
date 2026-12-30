/**
 * SKY Agent v3 — 询问卡片契约（R18）
 * ---------------------------------------------------------------------------
 * AI 通过 ui.ask 发起一次可包含多个问题的询问：
 *   questions: [{ id?, title, multiple?, options: [string | {label}] }]
 * - 每个问题固定由前端在最底部追加「其他」自定义输入，AI 不需要也不应自己添加；
 * - 单问题选项不限数量（契约给宽松硬上限防滥用；提示词建议 ≤10）；
 * - 支持单选 / 多选；
 * - 用户可提交回答，也可取消；取消时工具结果为 {answered:false, cancelled:true}，
 *   前端展示「用户未回答」，AI 继续工作而不是编造回答。
 */

export const ASK_LIMITS = Object.freeze({
    MAX_QUESTIONS: 12,
    MAX_TITLE: 2000,
    MAX_OPTIONS: 24,
    MAX_OPTION_LABEL: 300,
    MAX_OTHER: 2000,
    MAX_ID: 64
});

const asTrimmedText = (value, max) => {
    if (typeof value !== 'string') return '';
    const text = value.trim();
    if (!text) return '';
    return max && text.length > max ? text.slice(0, max) : text;
};

const normalizeOption = raw => {
    if (typeof raw === 'string') {
        const label = asTrimmedText(raw, ASK_LIMITS.MAX_OPTION_LABEL);
        return label ? {label} : null;
    }
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const label = asTrimmedText(raw.label !== undefined ? raw.label : raw.value, ASK_LIMITS.MAX_OPTION_LABEL);
        return label ? {label} : null;
    }
    return null;
};

/**
 * 校验并规范化询问输入。
 * @param {any} raw
 * @returns {{valid: boolean, errors: string[], ask: {questions: Array<{id: string, title: string, multiple: boolean, options: Array<{label: string}>}>}|null}}
 */
export const normalizeAskInput = raw => {
    const errors = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {valid: false, errors: ['询问内容必须是对象'], ask: null};
    }
    const rawQuestions = Array.isArray(raw.questions) ? raw.questions : [];
    if (rawQuestions.length === 0) {
        errors.push('questions 至少需要包含 1 个问题');
        return {valid: false, errors, ask: null};
    }
    if (rawQuestions.length > ASK_LIMITS.MAX_QUESTIONS) {
        errors.push(`questions 数量超过上限 ${ASK_LIMITS.MAX_QUESTIONS}`);
    }
    const usedIds = new Set();
    const questions = [];
    rawQuestions.slice(0, ASK_LIMITS.MAX_QUESTIONS).forEach((item, index) => {
        const rawQuestion = typeof item === 'string' ? {title: item} : item;
        if (!rawQuestion || typeof rawQuestion !== 'object' || Array.isArray(rawQuestion)) {
            errors.push(`questions[${index}] 必须是对象`);
            return;
        }
        const title = asTrimmedText(
            rawQuestion.title !== undefined ? rawQuestion.title : rawQuestion.question,
            ASK_LIMITS.MAX_TITLE
        );
        if (!title) {
            errors.push(`questions[${index}].title 不能为空`);
            return;
        }
        const rawOptions = Array.isArray(rawQuestion.options) ? rawQuestion.options : [];
        if (rawOptions.length > ASK_LIMITS.MAX_OPTIONS) {
            errors.push(`questions[${index}].options 数量超过上限 ${ASK_LIMITS.MAX_OPTIONS}`);
        }
        const options = [];
        rawOptions.slice(0, ASK_LIMITS.MAX_OPTIONS).forEach((option, optionIndex) => {
            const normalized = normalizeOption(option);
            if (!normalized) {
                errors.push(`questions[${index}].options[${optionIndex}] 缺少有效文本`);
                return;
            }
            options.push(normalized);
        });
        let id = asTrimmedText(rawQuestion.id, ASK_LIMITS.MAX_ID) || `q${index + 1}`;
        if (usedIds.has(id)) {
            let suffix = 2;
            while (usedIds.has(`${id}_${suffix}`)) suffix += 1;
            id = `${id}_${suffix}`;
        }
        usedIds.add(id);
        const multiple = rawQuestion.multiple === true ||
            rawQuestion.type === 'multiple' ||
            rawQuestion.mode === 'multiple';
        questions.push({id, title, multiple, options});
    });
    if (errors.length > 0 || questions.length === 0) {
        return {valid: false, errors: errors.length > 0 ? errors : ['没有问题'], ask: null};
    }
    return {valid: true, errors: [], ask: {questions}};
};

/**
 * 把用户提交的原始回答（按题目 id 的选项下标 + 其他文本）整理为可展示、可回传模型的答案。
 * @param {Array<{id: string, title: string, multiple: boolean, options: Array<{label: string}>}>} questions
 * @param {{cancelled?: boolean, aborted?: boolean, answers?: Array<{questionId?: string, selected?: number[], other?: string}>}} response
 */
export const buildAskResult = (questions, response = {}) => {
    const list = Array.isArray(questions) ? questions : [];
    if (response.cancelled || response.aborted) {
        return {answered: false, cancelled: true, answers: []};
    }
    const submitted = Array.isArray(response.answers) ? response.answers : [];
    const byId = new Map();
    submitted.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') return;
        const key = typeof entry.questionId === 'string' && entry.questionId
            ? entry.questionId
            : (list[index] ? list[index].id : '');
        if (key) byId.set(key, entry);
    });
    const answers = list.map(question => {
        const entry = byId.get(question.id) || {};
        const rawSelected = Array.isArray(entry.selected) ? entry.selected : [];
        const selectedIndices = [];
        rawSelected.forEach(value => {
            const idx = Number(value);
            if (!Number.isInteger(idx) || idx < 0 || idx >= question.options.length) return;
            if (!selectedIndices.includes(idx)) selectedIndices.push(idx);
        });
        const selected = (question.multiple ? selectedIndices : selectedIndices.slice(0, 1))
            .map(idx => question.options[idx].label);
        const other = asTrimmedText(entry.other, ASK_LIMITS.MAX_OTHER);
        const display = selected.slice();
        if (other) display.push(other);
        return {
            questionId: question.id,
            question: question.title,
            type: question.multiple ? 'multiple' : 'single',
            selected,
            other,
            display,
            answered: display.length > 0
        };
    });
    return {
        answered: answers.some(answer => answer.answered),
        cancelled: false,
        answers
    };
};