/**
 * 流式响应解析（R1）
 * ---------------------------------------------------------------------------
 * - parseSSE：Server-Sent Events（OpenAI / Anthropic / Gemini）
 * - readNDJSON：逐行 JSON（Ollama）
 * 两者都接受 fetch Response.body（Web ReadableStream），并在 reader 上逐块解码。
 * ---------------------------------------------------------------------------
 */

const getReader = body => {
    if (!body) throw new Error('响应没有 body');
    if (typeof body.getReader === 'function') return body.getReader();
    throw new Error('不支持的响应 body 类型（需要 Web ReadableStream）');
};

/**
 * 解析 SSE，逐事件 yield {event, data}
 * @param {ReadableStream} body
 * @returns {AsyncGenerator<{event: string, data: string}>}
 */
export async function* parseSSE(body) {
    const reader = getReader(body);
    const decoder = new TextDecoder();
    let buffer = '';
    let eventName = '';
    let dataLines = [];

    const flush = () => {
        if (dataLines.length === 0 && !eventName) return null;
        const payload = {event: eventName, data: dataLines.join('\n')};
        eventName = '';
        dataLines = [];
        return payload;
    };

    try {
        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, {stream: true});
            let newlineIndex = buffer.indexOf('\n');
            while (newlineIndex >= 0) {
                const line = buffer.slice(0, newlineIndex).replace(/\r$/, '');
                buffer = buffer.slice(newlineIndex + 1);
                if (line === '') {
                    const payload = flush();
                    if (payload) yield payload;
                } else if (line.startsWith('event:')) {
                    eventName = line.slice(6).trim();
                } else if (line.startsWith('data:')) {
                    dataLines.push(line.slice(5).replace(/^ /, ''));
                }
                newlineIndex = buffer.indexOf('\n');
            }
        }
        buffer += decoder.decode();
        if (buffer.trim() !== '') {
            const line = buffer.replace(/\r$/, '');
            if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
            else if (line.startsWith('event:')) eventName = line.slice(6).trim();
        }
        const payload = flush();
        if (payload) yield payload;
    } finally {
        try {
            reader.releaseLock();
        } catch (error) {
            // ignore
        }
    }
}

/**
 * 逐行解析 NDJSON
 * @param {ReadableStream} body
 * @returns {AsyncGenerator<object>}
 */
export async function* readNDJSON(body) {
    const reader = getReader(body);
    const decoder = new TextDecoder();
    let buffer = '';
    try {
        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, {stream: true});
            let newlineIndex = buffer.indexOf('\n');
            while (newlineIndex >= 0) {
                const line = buffer.slice(0, newlineIndex).trim();
                buffer = buffer.slice(newlineIndex + 1);
                if (line) yield JSON.parse(line);
                newlineIndex = buffer.indexOf('\n');
            }
        }
        buffer += decoder.decode();
        if (buffer.trim()) yield JSON.parse(buffer.trim());
    } finally {
        try {
            reader.releaseLock();
        } catch (error) {
            // ignore
        }
    }
}

/**
 * 把字符串切成 ReadableStream（测试用）
 * @param {string} text
 * @returns {ReadableStream}
 */
export const stringToStream = text => {
    const encoder = new TextEncoder();
    const chunks = [text];
    return new ReadableStream({
        start(controller) {
            chunks.forEach(chunk => controller.enqueue(encoder.encode(chunk)));
            controller.close();
        }
    });
};
