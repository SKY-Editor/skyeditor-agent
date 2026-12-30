/**
 * 最小 JSON Schema 校验器（R0 契约用）
 *
 * 为什么不用 ajv：
 *   - v3 的工具 schema 只需要“挡明显错误”（缺字段、类型错、枚举错），
 *     复杂约束（oneOf/patternProperties/$ref）交给能力自己的 handler 校验。
 *   - 少一个运行时依赖，Electron 与浏览器构建都更轻。
 *
 * 支持的关键字：
 *   type（string/number/integer/boolean/object/array/null）
 *   required、properties、additionalProperties（false 时拒绝未知字段）
 *   items、enum、minimum、maximum、minLength、maxLength
 */

const TYPES = {
    string: value => typeof value === 'string',
    number: value => typeof value === 'number' && Number.isFinite(value),
    integer: value => Number.isInteger(value),
    boolean: value => typeof value === 'boolean',
    object: value => value !== null && typeof value === 'object' && !Array.isArray(value),
    array: value => Array.isArray(value),
    null: value => value === null
};

const joinPath = (path, key) => (path ? `${path}.${key}` : String(key));

/**
 * 校验一个值是否符合 schema 子集
 * @param {any} value 待校验值
 * @param {object} schema JSON Schema（子集）
 * @param {string} [path] 当前路径，用于错误消息
 * @returns {{valid: boolean, errors: string[]}}
 */
export const validateSchema = (value, schema, path = '') => {
    const errors = [];
    if (!schema || typeof schema !== 'object') return {valid: true, errors};

    if (schema.type) {
        const types = Array.isArray(schema.type) ? schema.type : [schema.type];
        const matched = types.some(type => {
            const check = TYPES[type];
            return check ? check(value) : true;
        });
        if (!matched) {
            errors.push(`${path || 'value'} 应为 ${types.join(' | ')}`);
            return {valid: false, errors};
        }
    }

    if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
        errors.push(`${path || 'value'} 必须是 ${schema.enum.join(' / ')} 之一`);
    }

    if (typeof value === 'number') {
        if (typeof schema.minimum === 'number' && value < schema.minimum) {
            errors.push(`${path || 'value'} 不能小于 ${schema.minimum}`);
        }
        if (typeof schema.maximum === 'number' && value > schema.maximum) {
            errors.push(`${path || 'value'} 不能大于 ${schema.maximum}`);
        }
    }

    if (typeof value === 'string') {
        if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
            errors.push(`${path || 'value'} 长度不能小于 ${schema.minLength}`);
        }
        if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
            errors.push(`${path || 'value'} 长度不能大于 ${schema.maxLength}`);
        }
    }

    if (Array.isArray(value) && schema.items) {
        value.forEach((item, index) => {
            errors.push(...validateSchema(item, schema.items, `${path}[${index}]`).errors);
        });
    }

    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const properties = schema.properties || {};
        (schema.required || []).forEach(key => {
            if (value[key] === undefined) {
                errors.push(`${joinPath(path, key)} 必填`);
            }
        });
        Object.keys(properties).forEach(key => {
            if (value[key] !== undefined) {
                errors.push(...validateSchema(value[key], properties[key], joinPath(path, key)).errors);
            }
        });
        if (schema.additionalProperties === false) {
            Object.keys(value).forEach(key => {
                if (properties[key] === undefined) {
                    errors.push(`${joinPath(path, key)} 不是允许的字段`);
                }
            });
        }
    }

    return {valid: errors.length === 0, errors};
};
