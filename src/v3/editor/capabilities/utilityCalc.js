/**
 * 安全算术求值器（utility.calculate，R34）
 * ---------------------------------------------------------------------------
 * 不调用 eval / new Function：手写词法 + 递归下降，只支持数字、括号、四则运算、
 * 取余、幂、常量（pi / e / tau）和一组白名单数学函数。
 */

import {AgentError, ERROR_CODES} from '../../shared/errors.js';

export const MAX_EXPRESSION_LENGTH = 200;

const FUNCTIONS = Object.freeze({
    sqrt: {min: 1, max: 1, fn: args => Math.sqrt(args[0])},
    cbrt: {min: 1, max: 1, fn: args => Math.cbrt(args[0])},
    abs: {min: 1, max: 1, fn: args => Math.abs(args[0])},
    round: {min: 1, max: 1, fn: args => Math.round(args[0])},
    floor: {min: 1, max: 1, fn: args => Math.floor(args[0])},
    ceil: {min: 1, max: 1, fn: args => Math.ceil(args[0])},
    sin: {min: 1, max: 1, fn: args => Math.sin(args[0])},
    cos: {min: 1, max: 1, fn: args => Math.cos(args[0])},
    tan: {min: 1, max: 1, fn: args => Math.tan(args[0])},
    asin: {min: 1, max: 1, fn: args => Math.asin(args[0])},
    acos: {min: 1, max: 1, fn: args => Math.acos(args[0])},
    atan: {min: 1, max: 1, fn: args => Math.atan(args[0])},
    atan2: {min: 2, max: 2, fn: args => Math.atan2(args[0], args[1])},
    exp: {min: 1, max: 1, fn: args => Math.exp(args[0])},
    ln: {min: 1, max: 1, fn: args => Math.log(args[0])},
    log: {min: 1, max: 1, fn: args => Math.log10(args[0])},
    log10: {min: 1, max: 1, fn: args => Math.log10(args[0])},
    log2: {min: 1, max: 1, fn: args => Math.log2(args[0])},
    pow: {min: 2, max: 2, fn: args => Math.pow(args[0], args[1])},
    min: {min: 1, max: 32, fn: args => Math.min(...args)},
    max: {min: 1, max: 32, fn: args => Math.max(...args)},
    hypot: {min: 1, max: 32, fn: args => Math.hypot(...args)}
});

const CONSTANTS = Object.freeze({
    pi: Math.PI,
    e: Math.E,
    tau: Math.PI * 2
});

export const normalizeExpression = raw => String(raw == null ? '' : raw)
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/[−–]/g, '-')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
    .replace(/，/g, ',')
    .replace(/π/g, 'pi')
    .replace(/\*\*/g, '^')
    .trim();

const invalid = (message, details = {}) => new AgentError(ERROR_CODES.INPUT_INVALID, message, details);

const tokenize = expression => {
    const tokens = [];
    let index = 0;
    while (index < expression.length) {
        const ch = expression[index];
        if (/\s/.test(ch)) {
            index += 1;
            continue;
        }
        const rest = expression.slice(index);
        const numberMatch = rest.match(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/);
        if (numberMatch) {
            const value = Number(numberMatch[0]);
            if (!Number.isFinite(value)) {
                throw invalid(`数字超出可计算范围：${numberMatch[0]}`, {position: index + 1});
            }
            tokens.push({type: 'number', value, pos: index});
            index += numberMatch[0].length;
            continue;
        }
        const identMatch = rest.match(/^[A-Za-z_][A-Za-z0-9_]*/);
        if (identMatch) {
            tokens.push({type: 'ident', value: identMatch[0].toLowerCase(), pos: index});
            index += identMatch[0].length;
            continue;
        }
        if ('+-*/%^(),'.includes(ch)) {
            tokens.push({type: 'op', value: ch, pos: index});
            index += 1;
            continue;
        }
        throw invalid(`表达式包含无法识别的字符「${ch}」（位置 ${index + 1}）`, {position: index + 1});
    }
    return tokens;
};

/**
 * 计算算术表达式并返回有限数值。
 * @param {string} raw
 * @returns {{expression: string, result: number}}
 */
export const evaluateExpression = raw => {
    const expression = normalizeExpression(raw);
    if (!expression) throw invalid('expression 不能为空');
    if (expression.length > MAX_EXPRESSION_LENGTH) {
        throw invalid(`表达式过长（最多 ${MAX_EXPRESSION_LENGTH} 个字符）`, {length: expression.length});
    }
    const tokens = tokenize(expression);
    let pos = 0;

    const peek = () => tokens[pos] || null;
    const isOp = (value, token = peek()) => Boolean(token && token.type === 'op' && token.value === value);

    const finite = (value, hint) => {
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            throw invalid(`计算结果不是有限数值${hint ? `（${hint}）` : ''}`, {expression});
        }
        return value;
    };

    let parseExpression;
    let parseUnary;

    const parseFunctionCall = (name, startPos) => {
        const def = FUNCTIONS[name];
        const args = [];
        if (!isOp('(')) throw invalid(`函数 ${name} 后需要括号，如 ${name}(1)`, {position: startPos + 1});
        pos += 1; // (
        if (!isOp(')')) {
            args.push(parseExpression());
            while (isOp(',')) {
                pos += 1;
                args.push(parseExpression());
            }
        }
        if (!isOp(')')) throw invalid(`函数 ${name} 缺少右括号`, {position: startPos + 1});
        pos += 1; // )
        if (args.length < def.min || args.length > def.max) {
            const expected = def.min === def.max ? `${def.min}` : `${def.min}–${def.max}`;
            throw invalid(`函数 ${name} 需要 ${expected} 个参数，实际收到 ${args.length} 个`, {function: name});
        }
        return finite(def.fn(args), `函数 ${name} 的参数超出定义域`);
    };

    const parsePrimary = () => {
        const token = peek();
        if (!token) throw invalid('表达式不完整，缺少数字或括号', {expression});
        if (token.type === 'number') {
            pos += 1;
            return token.value;
        }
        if (token.type === 'ident') {
            pos += 1;
            const name = token.value;
            if (Object.prototype.hasOwnProperty.call(FUNCTIONS, name)) {
                return parseFunctionCall(name, token.pos);
            }
            if (Object.prototype.hasOwnProperty.call(CONSTANTS, name)) {
                return CONSTANTS[name];
            }
            throw invalid(`不支持的函数或常量：「${name}」`, {name});
        }
        if (isOp('(')) {
            pos += 1;
            const value = parseExpression();
            if (!isOp(')')) throw invalid('缺少右括号', {position: token.pos + 1});
            pos += 1;
            return value;
        }
        if (isOp(')')) throw invalid('括号内缺少表达式', {position: token.pos + 1});
        throw invalid(`意外的符号「${token.value}」（位置 ${token.pos + 1}）`, {position: token.pos + 1});
    };

    const parsePower = () => {
        const base = parsePrimary();
        if (isOp('^')) {
            pos += 1;
            const exponent = parseUnary(); // 右结合，且允许 2^-3
            return finite(Math.pow(base, exponent), '幂运算溢出或结果未定义');
        }
        return base;
    };

    parseUnary = () => {
        const token = peek();
        if (isOp('+')) {
            pos += 1;
            return parseUnary();
        }
        if (isOp('-')) {
            pos += 1;
            return -parseUnary();
        }
        return parsePower();
    };

    const parseTerm = () => {
        let value = parseUnary();
        while (peek() && peek().type === 'op' && ['*', '/', '%'].includes(peek().value)) {
            const op = peek().value;
            const opToken = peek();
            pos += 1;
            const right = parseUnary();
            if (op === '*') value = finite(value * right, '乘法溢出');
            else if (op === '/') {
                if (right === 0) throw invalid('不能除以 0', {position: opToken.pos + 1});
                value = finite(value / right, '除法溢出');
            } else {
                if (right === 0) throw invalid('不能对 0 取余', {position: opToken.pos + 1});
                value = finite(value % right, '取余结果未定义');
            }
        }
        return value;
    };

    parseExpression = () => {
        let value = parseTerm();
        while (peek() && peek().type === 'op' && ['+', '-'].includes(peek().value)) {
            const op = peek().value;
            pos += 1;
            const right = parseTerm();
            value = finite(op === '+' ? value + right : value - right, '加减运算溢出');
        }
        return value;
    };

    const result = parseExpression();
    if (pos < tokens.length) {
        const extra = tokens[pos];
        throw invalid(`表达式在第 ${extra.pos + 1} 个字符附近有多余内容「${extra.value}」`, {position: extra.pos + 1});
    }
    return {expression, result: finite(result, '结果溢出')};
};