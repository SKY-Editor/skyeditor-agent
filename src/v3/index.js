/**
 * skyeditor-agent v3 入口（R0）
 *
 * 只导出稳定的公共契约与骨架；内部实现文件不保证兼容。
 * 旧版 `src/index.js`（mount/unmount）仍然保留，R5 切换挂载时再替换。
 */

export {AgentError, ERROR_CODES, isAgentError} from './shared/errors.js';
export {
    DOMAINS,
    RISK_LEVELS,
    CONTEXT_LAYERS,
    MESSAGE_ROLES,
    UI_TYPES,
    assertCapabilityDescriptor,
    assertUIComponent,
    createContextItem,
    normalizeCapabilityResult,
    normalizeChatRequest
} from './shared/types.js';
export {validateSchema} from './shared/schema.js';
export {
    PERMISSION_MODES,
    DEFAULT_PERMISSION_MODE,
    normalizePermissionMode,
    getPermissionMode,
    describePermissionMode,
    createPermissionPolicy,
    evaluatePermission
} from './shared/permissions.js';

export {EventBus, createEventBus} from './core/eventBus.js';
export {AgentKernel, createKernel} from './core/kernel.js';

export {CapabilityRegistry, createCapabilityRegistry} from './editor/registry.js';
export {RevisionTracker, createRevisionTracker} from './editor/revision.js';
export {
    READ_ONLY_CAPABILITIES,
    WORKSPACE_CAPABILITIES,
    registerReadOnlyCapabilities,
    projectGetOverview,
    runtimeGetFps,
    fileGetWorkspace,
    fileListTree,
    fileStat,
    fileRead,
    fileSearch,
    fileReveal,
    UTILITY_CAPABILITIES,
    createUtilityCapabilities
} from './editor/capabilities/index.js';

/* ── R4：生成式 UI 协议 ─────────────────────────────────────── */
export {normalizeUIComponent, UI_CONTRACT_LIMITS} from './ui/uiContract.js';
export {createUIDispatcher, resolveActionInput} from './ui/uiDispatcher.js';

export {assertHost, createStubHost} from './host/hostContract.js';
export {createEditorHost, pruneNode} from './host/editorHost.js';
export {
  renderBlocksText,
  validateBlocksMap,
  collectScriptIds,
  countBlocksMap
} from './source/sourceTree.js';

/* ── R1：上下文 / Token / 模型 / Runtime ─────────────────────── */
export {
    estimateTextTokens,
    estimateMessageTokens,
    estimateMessagesTokens,
    estimateChatRequestTokens
} from './context/tokenEstimator.js';
export {createTokenBudget, DEFAULT_LAYER_RATIOS} from './context/tokenBudget.js';
export {ContextManager, createContextManager} from './context/contextManager.js';
export {buildSystemPrompt} from './context/systemPrompt.js';
export {summarizeMessages, extractAnchors, shouldCompact, splitForCompaction} from './context/compaction.js';
export {
    createSystemProvider,
    createProjectProvider,
    createHistoryProvider,
    createSummaryProvider,
    createSelectionProvider,
    createDefaultContextProviders
} from './context/providers/index.js';

export {TokenMeter, createTokenMeter, TOKEN_USAGE_STORAGE_KEY} from './token/meter.js';
export {createPricingTable, calculateCost} from './token/pricing.js';

export {
    ModelRegistry,
    createModelRegistry,
    normalizeProviderConfig,
    normalizeReasoningConfig,
    PROVIDER_TYPES,
    REASONING_LEVELS,
    DEFAULT_CAPABILITIES
} from './model/modelRegistry.js';
export {
    createSecretStore,
    MemorySecretStore,
    LocalStorageSecretStore,
    SessionStorageSecretStore,
    SkyAgentHostSecretStore
} from './model/secretStore.js';
export {ChatClient, createChatClient} from './model/chatClient.js';
export {
  MODEL_CONFIG_KEY,
  MODEL_CONFIG_VERSION,
  saveModelConfig,
  loadModelConfig,
  clearModelConfig
} from './model/modelStore.js';
export {createProvider, createOpenAIResponsesProvider} from './model/providers/index.js';

export {AgentRuntime, createAgentRuntime} from './runtime/agentRuntime.js';
export {createAgentStack} from './runtime/createAgentStack.js';

/* ── R5：会话持久化 / 多窗口通道 ───────────────────────────── */
export {
    SESSION_STORE_VERSION,
    SESSION_STORAGE_KEY,
    MIGRATION_MARKER_KEY,
    LEGACY_SESSIONS_KEY,
    LEGACY_RETAIN_MS,
    MAX_SESSIONS,
    serializeMessage,
    serializeSession,
    normalizeStoredSession,
    loadStoredSessions,
    dumpSessions,
    createMemoryBackend,
    createLocalStorageBackend,
    createIndexedDbBackend,
    createSessionStore,
    migrateLegacySessions,
    cleanupLegacySessions,
    createSessionPersistence,
    sessionToChatView
} from './storage/sessionStore.js';
export {
    AGENT_CHANNEL_NAME,
    AGENT_CHANNEL_KIND,
    createBroadcastTransport,
    createSkyAgentHostTransport,
    createMemoryTransportHub,
    createDefaultTransport,
    createAgentChannel
} from './window/agentChannel.js';
