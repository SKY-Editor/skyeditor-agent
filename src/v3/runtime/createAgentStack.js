/**
 * Agent Stack 工厂（R1）
 * ---------------------------------------------------------------------------
 * 把上下文、Token、模型、Runtime 一次组装好，宿主只需要：
 *   const stack = createAgentStack({kernel, providers, routing});
 *   for await (const chunk of stack.runtime.chat({text: '...'})) { ... }
 * ---------------------------------------------------------------------------
 */

import {createModelRegistry} from '../model/modelRegistry.js';
import {createSecretStore} from '../model/secretStore.js';
import {createChatClient} from '../model/chatClient.js';
import {createTokenMeter, TOKEN_USAGE_STORAGE_KEY} from '../token/meter.js';
import {createContextManager} from '../context/contextManager.js';
import {createDefaultContextProviders} from '../context/providers/index.js';
import {createAgentRuntime} from './agentRuntime.js';
import {createSessionPersistence} from '../storage/sessionStore.js';

export const createAgentStack = ({
    kernel,
    providers = [],
    routing = {},
    budget,
    limits,
    pricing,
    fetchImpl,
    secretStoreKind = 'memory',
    secrets = {},
    contextProviders,
    maxMessages = 24,
    // Token 用量持久化存储（浏览器默认 localStorage；Node/测试无 localStorage 时自动退化为内存）
    usageStorage,
    usageStorageKey = TOKEN_USAGE_STORAGE_KEY,
    // R5：会话持久化（createSessionStore(...) 的返回值）。传了才会保存/恢复会话。
    sessionStore = null
} = {}) => {
    if (!kernel) throw new Error('createAgentStack 需要 kernel');
    const secretStore = createSecretStore({kind: secretStoreKind, secrets});
    const registry = createModelRegistry({providers, routing});
    let defaultUsageStorage = null;
    if (usageStorage !== undefined) {
        defaultUsageStorage = usageStorage;
    } else {
        try {
            if (typeof localStorage !== 'undefined' && localStorage) defaultUsageStorage = localStorage;
        } catch (error) {
            defaultUsageStorage = null;
        }
    }
    const meter = createTokenMeter({
        limits,
        pricing,
        storage: defaultUsageStorage,
        storageKey: usageStorageKey
    });
    const contextManager = createContextManager({
        kernel,
        providers: contextProviders || createDefaultContextProviders({kernel, maxMessages}),
        budget
    });
    const chatClient = createChatClient({
        registry,
        meter,
        fetchImpl,
        secretStore
    });
    const persistence = sessionStore
        ? createSessionPersistence({
            kernel,
            store: sessionStore,
            getUsage: sessionId => meter.getSessionUsage(sessionId)
        })
        : null;
    const runtime = createAgentRuntime({
        kernel,
        contextManager,
        chatClient,
        meter,
        registry,
        persistence
    });
    return {
        kernel,
        registry,
        meter,
        contextManager,
        chatClient,
        runtime,
        secretStore,
        persistence,
        uiDispatcher: runtime.uiDispatcher,
        dispatchUIEvent: event => runtime.dispatchUIEvent(event)
    };
};
