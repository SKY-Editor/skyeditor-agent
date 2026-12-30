/**
 * 模型请求同源代理改写（v3）
 * ---------------------------------------------------------------------------
 * 浏览器直连智谱 `https://open.bigmodel.cn/api/paas/v4/chat/completions` 会被 CORS
 * 拦截：预检响应不带 Access-Control-Allow-Origin / Allow-Headers，fetch 直接抛
 * TypeError: Failed to fetch（经 ChatClient 归一为 E_MODEL_REQUEST_FAILED）。
 *
 * 与 v1 的 providerAdapters.toSameOriginProxyBase 保持一致：在浏览器 http(s) 环境
 * 下把智谱官方 baseUrl 改写为同源 `${origin}/api/paas/v4`，由 webpack-dev-server
 * （/api/paas/v4 代理）或生产服务器（scratch-gui/server.js）转发到 open.bigmodel.cn。
 *
 * 以下情况不改写：
 *   - 非浏览器环境（Node 测试 / CLI，没有 CORS 约束）
 *   - origin 不是 http(s)（如 Electron 直接 file:// 加载，同源代理不可用）
 *   - 用户配置的不是智谱官方地址（自定义中转 / 其它厂商维持直连）
 */

const SAME_ORIGIN_RULES = [
    {
        pattern: /^https?:\/\/open\.bigmodel\.cn\/api\/paas\/v4(?:\/|$)/i,
        path: '/api/paas/v4'
    }
];

/**
 * @param {string} baseUrl 用户/配置中的 Provider Base URL
 * @param {string} [origin] 可选，覆盖浏览器 location.origin（测试用）
 * @returns {string} 改写后的 Base URL（无尾部斜杠）
 */
export const rewriteSameOriginBaseUrl = (baseUrl, origin) => {
    const raw = String(baseUrl || '').trim().replace(/\/+$/, '');
    if (!raw) return raw;

    let currentOrigin = origin;
    if (currentOrigin === undefined) {
        currentOrigin = typeof window !== 'undefined' && window.location
            ? window.location.origin
            : '';
    }
    if (!currentOrigin || !/^https?:\/\//i.test(currentOrigin)) return raw;
    const normalizedOrigin = String(currentOrigin).replace(/\/+$/, '');

    for (const rule of SAME_ORIGIN_RULES) {
        if (rule.pattern.test(raw)) {
            return raw.replace(rule.pattern, `${normalizedOrigin}${rule.path}`);
        }
    }
    return raw;
};