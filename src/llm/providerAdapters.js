/**
 * LLM 接入层：OpenAI 兼容协议适配器（openai / deepseek / zhipu / custom）
 * 手写 SSE 流式解析，支持：
 * - 流式文本（onText）
 * - 思维链/推理提取（onReasoning）：reasoning_content / reasoning / reasoning_text / thinking 等字段
 * - 工具调用增量合并（onToolCalls）
 * - 400 降级（去掉 stream_options 重试一次）
 *
 * 同源代理（绕开智谱 /chat/completions CORS 预检）：
 * 浏览器直连 https://open.bigmodel.cn/api/paas/v4/chat/completions 会被 CORS 预检
 * 拦截（Failed to fetch，/models 等端点虽带 CORS 头但 /chat/completions 预检失败）。
 * 因此当 baseUrl 为智谱官方地址时，在浏览器环境统一改写为同源路径
 * `${location.origin}/api/paas/v4/...`，由开发服务器（webpack-dev-server /api/paas/v4
 * 代理）或生产静态服务器（scratch-gui/server.js）转发到 open.bigmodel.cn，
 * 请求头（Authorization/Content-Type）原样透传，语义与直连完全一致。
 * 若用户配置了非官方 baseUrl（如自建 OpenAI 兼容中转），则不做改写，维持原直连行为。
 */

export const PROVIDERS = [
  { id: 'deepseek', name: 'DeepSeek', defaultBaseUrl: 'https://api.deepseek.com', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { id: 'zhipu', name: '智谱AI', defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['GLM-4.5-Flash', 'GLM-4.7-Flash', 'glm-4-plus'] },
  { id: 'openai', name: 'OpenAI', defaultBaseUrl: 'https://api.openai.com/v1', models: ['gpt-4o', 'gpt-4o-mini'] },
  { id: 'custom', name: '自定义(OpenAI兼容)', defaultBaseUrl: '', models: [] }
];

export function isProviderImplemented(provider) {
  return PROVIDERS.some(p => p.id === provider);
}

/**
 * 智谱官方 baseUrl 同源代理改写。
 * 仅当 baseUrl 以智谱官方路径 https://open.bigmodel.cn/api/paas/v4 开头时，
 * 在浏览器环境下把 host 换成 location.origin（路径后缀原样保留），
 * 使请求落到同源 /api/paas/v4/...，由 devServer / server.js 代理转发，绕开 CORS 预检。
 * 非浏览器环境（Node 无 CORS 约束）或非官方地址（自定义中转）不做改写。
 */
function toSameOriginProxyBase(base) {
  if (typeof window === 'undefined' || !window.location || !window.location.origin) return base;
  const replaced = base.replace(
    /^https?:\/\/open\.bigmodel\.cn\/api\/paas\/v4/,
    `${window.location.origin}/api/paas/v4`
  );
  return replaced === base ? base : replaced;
}

function normalizeBaseUrl(agent) {
  let base = (agent.baseUrl || '').trim();
  if (!base) {
    const p = PROVIDERS.find(x => x.id === agent.provider);
    base = p ? p.defaultBaseUrl : '';
  }
  if (!base) throw new Error('缺少 baseUrl，请在设置中填写 API 地址');
  return toSameOriginProxyBase(base);
}

/**
 * 发送一次聊天补全请求（流式）。
 * @param {object} params
 *   agent: { provider, baseUrl, apiKey, modelName }
 *   messages, tools, signal
 *   onText(text), onReasoning(text), onToolCalls(calls)
 * @returns {Promise<{content, reasoning, toolCalls}>}
 */
export async function sendChatCompletion(params) {
  const {
    agent, messages, tools, signal,
    onText, onReasoning, onToolCalls
  } = params;

  const baseUrl = normalizeBaseUrl(agent);
  const url = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : `${baseUrl.replace(/\/+$/, '')}/chat/completions`;

  const body = {
    model: agent.modelName,
    messages,
    stream: true,
    stream_options: { include_usage: true }
  };
  if (tools && tools.length) body.tools = tools;

  const headers = { 'Content-Type': 'application/json' };
  if (agent.apiKey) headers.Authorization = `Bearer ${agent.apiKey}`;

  let resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });

  // 400 降级：部分服务端不支持 stream_options
  if (resp.status === 400) {
    delete body.stream_options;
    resp = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  }

  if (!resp.ok) {
    const text = await resp.text().catch(() => '');
    throw new Error(`LLM 请求失败 ${resp.status}: ${text.slice(0, 300)}`);
  }

  if (!resp.body) {
    throw new Error(`LLM 响应无内容体(status=${resp.status})`);
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoningText = '';
  const toolCalls = [];
  let finished = false;
  let streamError = null;

  for (;;) {
    let chunk;
    try {
      chunk = await reader.read();
    } catch (e) {
      if (!(signal && signal.aborted)) streamError = e;
      break;
    }
    const { done, value } = chunk;
    if (done) {
      // 处理缓冲区残留（服务端最后一段可能不带尾换行，如 [DONE]）
      if (buffer.trim()) {
        const trimmed = buffer.trim();
        if (trimmed.startsWith('data:')) {
          const data = trimmed.slice(5).trim();
          if (data === '[DONE]') {
            finished = true;
          } else {
            try {
              const parsed = JSON.parse(data);
              if (parsed.error) throw new Error(typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error));
              const choice = parsed.choices && parsed.choices[0];
              if (choice && choice.finish_reason) finished = true;
            } catch (e) {
              if (e instanceof SyntaxError) {
                // 残留片段非完整 JSON，忽略
              } else {
                throw e;
              }
            }
          }
        }
      }
      break;
    }
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') {
        finished = true;
        continue;
      }
      let parsed;
      try {
        parsed = JSON.parse(data);
      } catch (e) {
        continue;
      }
      if (parsed.error) throw new Error(typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error));
      const choice = parsed.choices && parsed.choices[0];
      if (!choice) continue;
      const delta = choice.delta || {};

      const reason = getReasoningDelta(delta);

      // 同一帧里 reasoning_content 与 content 并存（模型双写）时，改前整帧丢弃 content，
      // 后果是正式回答被推迟到"第一个纯 content 帧"才出现——实测回答卡空等 8.8 秒、期间只有
      // 「思考中…」占位，用户观感就是"不是流式，最后才出"。现在改为 content 一律即时下发，
      // 重复交给上层 stageRouter 按文本相似度去重（思考区里与回答重复的段落会被剔除），
      // 既保证真流式，又不会出现同一段内容占两个框。
      if (typeof delta.content === 'string' && delta.content) {
        content += delta.content;
        if (onText) onText(delta.content);
      }

      if (reason) {
        reasoningText += reason;
        if (onReasoning) onReasoning(reason);
      }

      if (delta.tool_calls) {
        for (const tc of delta.tool_calls) {
          const idx = tc.index !== undefined ? tc.index : toolCalls.length;
          let target = toolCalls.find(t => t.index === idx);
          if (!target) {
            target = { index: idx, id: tc.id || '', type: 'function', function: { name: '', arguments: '' } };
            toolCalls.push(target);
          }
          if (tc.id) target.id = tc.id;
          if (tc.function) {
            if (tc.function.name) target.function.name += tc.function.name;
            if (tc.function.arguments) target.function.arguments += tc.function.arguments;
          }
          if (onToolCalls) onToolCalls(cloneToolCalls(toolCalls));
        }
      }

      if (choice.finish_reason) finished = true;
    }
  }

  try { reader.releaseLock(); } catch (e) { /* ignore */ }
  if (streamError) {
    throw new Error(`流读取中断: ${streamError.message || String(streamError)}`);
  }
  if (!finished && !(signal && signal.aborted)) {
    throw new Error('Stream ended unexpectedly');
  }

  return {
    content,
    reasoning: reasoningText,
    toolCalls: toolCalls.map(t => ({ id: t.id, type: t.type, function: { name: t.function.name, arguments: t.function.arguments } }))
  };
}

function cloneToolCalls(calls) {
  return calls.map(c => ({ ...c, function: { name: c.function.name, arguments: c.function.arguments } }));
}

function getReasoningDelta(delta) {
  const candidates = ['reasoning_content', 'reasoning', 'reasoning_text', 'reasoning_details', 'reasoning_delta', 'thinking'];
  for (const key of candidates) {
    const v = delta[key];
    if (typeof v === 'string' && v) return v;
    if (v && typeof v === 'object') {
      const text = collectText(v);
      if (text) return text;
    }
  }
  return '';
}

function collectText(v) {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(collectText).join('');
  if (v && typeof v === 'object') {
    for (const k of ['reasoning_content', 'reasoning', 'reasoning_text', 'text', 'content', 'output_text']) {
      if (v[k] !== undefined) {
        const t = collectText(v[k]);
        if (t) return t;
      }
    }
  }
  return '';
}
