/**
 * Provider 工厂：按 type 分派到具体适配器
 */
import {createOpenAICompatibleProvider} from './openaiCompatible.js';
import {createOpenAIResponsesProvider} from './openaiResponses.js';
import {createAnthropicProvider} from './anthropic.js';
import {createGeminiProvider} from './gemini.js';
import {createOllamaProvider} from './ollama.js';

export {createOpenAICompatibleProvider} from './openaiCompatible.js';
export {createOpenAIResponsesProvider} from './openaiResponses.js';
export {createAnthropicProvider} from './anthropic.js';
export {createGeminiProvider} from './gemini.js';
export {createOllamaProvider} from './ollama.js';

export const createProvider = (config, options = {}) => {
    switch (config.type) {
    case 'openai-compatible':
    case 'lmstudio':
    case 'custom-gateway':
        return createOpenAICompatibleProvider(config, options);
    case 'openai-responses':
        return createOpenAIResponsesProvider(config, options);
    case 'anthropic':
        return createAnthropicProvider(config, options);
    case 'gemini':
        return createGeminiProvider(config, options);
    case 'ollama':
        return createOllamaProvider(config, options);
    default:
        throw new Error(`未知 Provider type：${config.type}`);
    }
};
