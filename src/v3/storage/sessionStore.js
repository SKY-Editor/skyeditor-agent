/**
 * 会话持久化（R5）
 * ---------------------------------------------------------------------------
 * 目标（对应规划 10.4 / 12）：
 *   - Agent 窗口关闭再打开 / 页面刷新后，会话与消息恢复（含工具摘要与生成式 UI 卡）
 *   - 存储：IndexedDB（浏览器 / Electron）；不可用时降级 localStorage；测试用 memory
 *   - 旧版 localStorage 键（skyeditor-agent-sessions-v1）迁移到 v2 schema：
 *     只迁移文本与工具摘要，不迁移大附件 / 截图；原键保留 30 天后清理
 *   - 迁移失败不阻塞启动：返回 error 信息并保留旧键
 *
 * 本文件不依赖 React / DOM 全局，可在 node 直接测试。
 * ---------------------------------------------------------------------------
 */

import {hasSessionStats, normalizeSessionStats} from '../shared/sessionStats.js';

export const SESSION_STORE_VERSION = 2;
export const SESSION_STORAGE_KEY = 'sky-agent-sessions-v2';
export const MIGRATION_MARKER_KEY = 'sky-agent-migration-v1';
export const LEGACY_SESSIONS_KEY = 'skyeditor-agent-sessions-v1';
export const LEGACY_LAST_SESSION_KEY = 'skyeditor-agent-last-session-v1';
export const LEGACY_RETAIN_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_SESSIONS = 30;
export const MAX_MESSAGE_CHARS = 20000;
export const MAX_TOOL_CHARS = 16000;
export const MAX_MESSAGE_IMAGES = 6;

const truncateText = (value, max) => {
    const text = typeof value === 'string' ? value : String(value === undefined || value === null ? '' : value);
    return text.length > max ? `${text.slice(0, max)}…[truncated]` : text;
};

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const sanitizeAttachments = list => {
    if (!Array.isArray(list)) return [];
    return list.filter(item => isPlainObject(item) && item.name).slice(0, 6).map(item => {
        const output = {
            id: String(item.id || ''),
            name: String(item.name || ''),
            kind: ['text', 'image', 'binary'].includes(item.kind) ? item.kind : 'binary',
            size: Number(item.size) || 0,
            sizeText: String(item.sizeText || ''),
            mime: String(item.mime || '')
        };
        if (item.truncated) output.truncated = true;
        if (typeof item.text === 'string' && item.text) output.text = truncateText(item.text, MAX_MESSAGE_CHARS);
        return output;
    });
};

const sanitizeContentParts = parts => {
    if (!Array.isArray(parts)) return [];
    const output = [];
    let images = 0;
    parts.forEach(part => {
        if (!isPlainObject(part)) return;
        if (part.type === 'text') {
            const text = truncateText(part.text || '', MAX_MESSAGE_CHARS);
            if (text) output.push({type: 'text', text});
        } else if (part.type === 'image_url' && images < MAX_MESSAGE_IMAGES) {
            const url = part.image_url && typeof part.image_url === 'object' ? part.image_url.url : (part.image_url || part.url);
            if (typeof url === 'string' && (/^data:image\//i.test(url) || /^https?:\/\//i.test(url))) {
                output.push({type: 'image_url', image_url: {url}});
                images += 1;
            }
        }
    });
    return output;
};

const normalizeUsage = usage => {
    if (!isPlainObject(usage)) return null;
    const inputTokens = Number(usage.inputTokens) || 0;
    const outputTokens = Number(usage.outputTokens) || 0;
    return {
        inputTokens,
        outputTokens,
        cachedTokens: Number(usage.cachedTokens) || 0,
        totalTokens: Number(usage.totalTokens) || inputTokens + outputTokens,
        cost: Number(usage.cost) || 0,
        currency: typeof usage.currency === 'string' ? usage.currency : 'USD',
        requests: Number(usage.requests) || 0,
        pricedRequests: Number(usage.pricedRequests) || 0
    };
};

/**
 * 序列化消息：只保留上下文需要的字段；超长内容截断（工具结果里的超大 data URI 会被截掉）
 * @param {object} message
 * @returns {object|null}
 */
export const serializeMessage = message => {
    if (!isPlainObject(message)) return null;
    const role = message.role;
    if (role === 'user') {
        const output = {role: 'user', content: truncateText(message.content || '', MAX_MESSAGE_CHARS)};
        const createdAt = Number(message.createdAt) || 0;
        if (createdAt > 0) output.createdAt = createdAt;
        const attachments = sanitizeAttachments(message.attachments);
        if (attachments.length > 0) output.attachments = attachments;
        const parts = sanitizeContentParts(message.contentParts);
        if (parts.some(part => part.type === 'image_url')) output.contentParts = parts;
        return output;
    }
    if (role === 'assistant') {
        const output = {role: 'assistant', content: truncateText(message.content || '', MAX_MESSAGE_CHARS)};
        if (typeof message.reasoning === 'string' && message.reasoning) {
            output.reasoning = truncateText(message.reasoning, MAX_MESSAGE_CHARS);
        }
        const thinkMs = Number(message.thinkMs) || 0;
        if (thinkMs > 0) output.thinkMs = thinkMs;
        if (Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
            output.toolCalls = message.toolCalls.map(call => ({
                id: call && call.id ? String(call.id) : '',
                name: call && call.name ? String(call.name) : '',
                arguments: truncateText((call && call.arguments) || '{}', 8000)
            }));
        }
        // R10：消息操作栏元信息（完成时间 / 本轮用量 / 模型），可选字段不影响旧会话
        const finishedAt = Number(message.finishedAt) || 0;
        if (finishedAt > 0) output.finishedAt = finishedAt;
        const usage = normalizeUsage(message.usage);
        if (usage) output.usage = usage;
        if (typeof message.provider === 'string' && message.provider) output.provider = message.provider;
        if (typeof message.model === 'string' && message.model) output.model = message.model;
        return output;
    }
    if (role === 'tool') {
        return {
            role: 'tool',
            toolCallId: message.toolCallId ? String(message.toolCallId) : '',
            toolName: message.toolName || message.name || '',
            content: truncateText(message.content || '', MAX_TOOL_CHARS)
        };
    }
    return null;
};

const serializeTurn = turn => {
    if (!isPlainObject(turn)) return null;
    const output = {
        id: String(turn.id || ''),
        goal: truncateText(turn.goal || '', 500),
        status: String(turn.status || 'completed'),
        startedAt: Number(turn.startedAt) || 0
    };
    if (turn.endedAt) output.endedAt = Number(turn.endedAt) || 0;
    if (turn.error) output.error = {code: turn.error.code || '', message: truncateText(turn.error.message || '', 500)};
    const usage = normalizeUsage(turn.usage);
    if (usage) output.usage = usage;
    return output;
};

/**
 * 序列化一个 kernel Session
 * @param {object} session
 * @param {{usage?: object, now?: number}} [options]
 */
export const serializeSession = (session, {usage, now = Date.now()} = {}) => {
    if (!isPlainObject(session) || !session.id) return null;
    const output = {
        id: String(session.id),
        title: truncateText(session.title || '', 80),
        projectId: String(session.projectId || ''),
        // R8/R19：会话所属 Agent 工作区项目与权限模式（无归属会话保持空字符串，不自动归到项目）
        workspaceProjectId: String(session.workspaceProjectId || ''),
        permissionMode: String(session.permissionMode || ''),
        createdAt: Number(session.createdAt) || now,
        updatedAt: Number(session.updatedAt) || now,
        turns: (Array.isArray(session.turns) ? session.turns : []).map(serializeTurn).filter(Boolean).slice(-50),
        messages: (Array.isArray(session.messages) ? session.messages : []).map(serializeMessage).filter(Boolean)
    };
    const normalizedUsage = normalizeUsage(usage || session.usage);
    if (normalizedUsage) output.usage = normalizedUsage;
    // R44：会话统计（耗时 / TTFT / TPS / 上下文构成）可选持久化
    const normalizedStats = normalizeSessionStats(session.stats);
    if (hasSessionStats(normalizedStats)) output.stats = normalizedStats;
    if (session.pinned) output.pinned = true;
    if (session.archived) output.archived = true;
    if (session.legacy) output.legacy = true;
    return output;
};

/**
 * 规范化存储里读出来的会话（防御脏数据）
 * @param {object} raw
 * @returns {object|null}
 */
export const normalizeStoredSession = raw => {
    if (!isPlainObject(raw) || typeof raw.id !== 'string' || !raw.id) return null;
    const created = Number(raw.createdAt) || Date.now();
    const updated = Number(raw.updatedAt) || created;
    const session = {
        id: raw.id,
        title: truncateText(raw.title || '', 80),
        projectId: String(raw.projectId || ''),
        workspaceProjectId: String(raw.workspaceProjectId || ''),
        permissionMode: String(raw.permissionMode || ''),
        createdAt: created,
        updatedAt: updated,
        turns: (Array.isArray(raw.turns) ? raw.turns : []).map(serializeTurn).filter(Boolean),
        messages: (Array.isArray(raw.messages) ? raw.messages : []).map(serializeMessage).filter(Boolean)
    };
    const usage = normalizeUsage(raw.usage);
    if (usage) session.usage = usage;
    const normalizedStats = normalizeSessionStats(raw.stats);
    if (hasSessionStats(normalizedStats)) session.stats = normalizedStats;
    if (raw.pinned) session.pinned = true;
    if (raw.archived) session.archived = true;
    if (raw.legacy) session.legacy = true;
    return session;
};

/**
 * 解析存储内容（字符串或对象）为 `{version, savedAt, sessions}`
 * @param {string|object|null} raw
 */
export const loadStoredSessions = raw => {
    if (raw === null || raw === undefined || raw === '') return null;
    let parsed = raw;
    if (typeof raw === 'string') {
        try {
            parsed = JSON.parse(raw);
        } catch (error) {
            return null;
        }
    }
    if (!isPlainObject(parsed)) return null;
    if (parsed.version !== SESSION_STORE_VERSION) return null;
    if (!Array.isArray(parsed.sessions)) return null;
    return {
        version: SESSION_STORE_VERSION,
        savedAt: Number(parsed.savedAt) || 0,
        sessions: parsed.sessions.map(normalizeStoredSession).filter(Boolean)
    };
};

/**
 * 生成存储字符串（按 updatedAt 倒序，超过 maxSessions 丢最旧）
 * @param {Iterable<object>|object} sessions Map | Array | 普通对象
 * @param {{now?: number, maxSessions?: number}} [options]
 */
export const dumpSessions = (sessions, {now = Date.now(), maxSessions = MAX_SESSIONS} = {}) => {
    let list = [];
    if (sessions instanceof Map) list = Array.from(sessions.values());
    else if (Array.isArray(sessions)) list = sessions.slice();
    else if (isPlainObject(sessions)) list = Object.values(sessions);
    const serialized = list
        .map(session => serializeSession(session, {now}))
        .filter(Boolean)
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, maxSessions);
    return JSON.stringify({
        version: SESSION_STORE_VERSION,
        savedAt: now,
        sessions: serialized
    });
};

/* ── 存储后端 ────────────────────────────────────────────── */

/** 内存后端（测试 / 单次会话） */
export const createMemoryBackend = (initial = null) => {
    let value = initial;
    return {
        kind: 'memory',
        async read() {
            return value;
        },
        async write(next) {
            value = next;
            return true;
        },
        async remove() {
            value = null;
            return true;
        }
    };
};

/** localStorage 后端（IndexedDB 不可用时的降级） */
export const createLocalStorageBackend = ({storage, key = SESSION_STORAGE_KEY} = {}) => {
    const resolve = () => {
        if (storage) return storage;
        try {
            if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
        } catch (error) {
            // 隐私模式等
        }
        return null;
    };
    return {
        kind: 'localStorage',
        async read() {
            const store = resolve();
            if (!store) return null;
            try {
                return store.getItem(key);
            } catch (error) {
                return null;
            }
        },
        async write(value) {
            const store = resolve();
            if (!store) return false;
            try {
                store.setItem(key, value);
                return true;
            } catch (error) {
                return false;
            }
        },
        async remove() {
            const store = resolve();
            if (!store) return false;
            try {
                store.removeItem(key);
                return true;
            } catch (error) {
                return false;
            }
        }
    };
};

/** IndexedDB 后端（浏览器 / Electron；单 object store 键值） */
export const createIndexedDbBackend = ({
    indexedDBImpl,
    dbName = 'sky-agent',
    storeName = 'kv',
    key = 'sessions-v2'
} = {}) => {
    const resolve = () => {
        if (indexedDBImpl) return indexedDBImpl;
        try {
            if (typeof globalThis !== 'undefined' && globalThis.indexedDB) return globalThis.indexedDB;
        } catch (error) {
            // ignore
        }
        return null;
    };
    let dbPromise = null;
    const openDb = () => {
        if (dbPromise) return dbPromise;
        const idb = resolve();
        if (!idb || typeof idb.open !== 'function') return Promise.reject(new Error('当前环境没有 IndexedDB'));
        dbPromise = new Promise((resolveOpen, rejectOpen) => {
            const request = idb.open(dbName, 1);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (!db.objectStoreNames.contains(storeName)) db.createObjectStore(storeName);
            };
            request.onsuccess = () => resolveOpen(request.result);
            request.onerror = () => rejectOpen(request.error || new Error('IndexedDB 打开失败'));
        });
        return dbPromise;
    };
    const run = async (mode, action) => {
        const db = await openDb();
        return new Promise((resolveRun, rejectRun) => {
            const tx = db.transaction(storeName, mode);
            const store = tx.objectStore(storeName);
            const request = action(store);
            tx.oncomplete = () => resolveRun(request ? request.result : undefined);
            tx.onerror = () => rejectRun(tx.error || (request && request.error) || new Error('IndexedDB 事务失败'));
            tx.onabort = () => rejectRun(tx.error || new Error('IndexedDB 事务中止'));
        });
    };
    return {
        kind: 'indexedDB',
        async read() {
            try {
                const value = await run('readonly', store => store.get(key));
                return typeof value === 'string' ? value : null;
            } catch (error) {
                return null;
            }
        },
        async write(value) {
            try {
                await run('readwrite', store => store.put(value, key));
                return true;
            } catch (error) {
                return false;
            }
        },
        async remove() {
            try {
                await run('readwrite', store => store.delete(key));
                return true;
            } catch (error) {
                return false;
            }
        }
    };
};

/* ── SessionStore ────────────────────────────────────────── */

/**
 * @param {{backend: object, now?: () => number, maxSessions?: number}} options
 */
export const createSessionStore = ({backend, now = () => Date.now(), maxSessions = MAX_SESSIONS} = {}) => {
    if (!backend) throw new Error('createSessionStore 需要 backend');
    return {
        backend,
        async load() {
            try {
                const raw = await backend.read();
                return loadStoredSessions(raw);
            } catch (error) {
                return null;
            }
        },
        /**
         * @param {Map|Array|object} sessions kernel.sessions 或数组
         * @param {{usageBySession?: object}} [options]
         */
        async save(sessions, {usageBySession = null} = {}) {
            try {
                const timestamp = now();
                let list = [];
                if (sessions instanceof Map) list = Array.from(sessions.values());
                else if (Array.isArray(sessions)) list = sessions.slice();
                else if (isPlainObject(sessions)) list = Object.values(sessions);
                const prepared = list.map(session => {
                    const enriched = session && typeof session === 'object' ? session : null;
                    if (!enriched) return null;
                    const usage = usageBySession && typeof usageBySession === 'function'
                        ? usageBySession(enriched.id)
                        : (usageBySession && usageBySession[enriched.id]);
                    const copy = {...enriched, updatedAt: enriched.updatedAt || timestamp};
                    if (usage) copy.usage = usage;
                    return serializeSession(copy, {usage, now: timestamp});
                }).filter(Boolean);
                const raw = dumpSessions(prepared, {now: timestamp, maxSessions});
                return await backend.write(raw) !== false;
            } catch (error) {
                return false;
            }
        },
        async clear() {
            try {
                return await backend.remove() !== false;
            } catch (error) {
                return false;
            }
        }
    };
};

/* ── 旧版 localStorage 迁移（30 天保留） ─────────────────── */

const getStorageLike = storage => {
    if (storage) return storage;
    try {
        if (typeof globalThis !== 'undefined' && globalThis.localStorage) return globalThis.localStorage;
    } catch (error) {
        // ignore
    }
    return null;
};

const readJson = (storage, key) => {
    try {
        const raw = storage.getItem(key);
        if (!raw) return {found: false, raw: null, value: null, error: null};
        return {found: true, raw, value: JSON.parse(raw), error: null};
    } catch (error) {
        return {found: true, raw: null, value: null, error};
    }
};

const summarizeLegacyBlocks = blocks => {
    if (!Array.isArray(blocks)) return '';
    const lines = [];
    blocks.forEach(block => {
        if (!isPlainObject(block) || block.type !== 'tool') return;
        const tc = isPlainObject(block.tc) ? block.tc : {};
        const name = tc.name || 'tool';
        const status = tc.status || block.status || 'done';
        lines.push(`工具 ${name}：${status}`);
    });
    return lines.length > 0 ? `\n\n[工具摘要] ${lines.join('；')}` : '';
};

const migrateLegacySession = legacy => {
    if (!isPlainObject(legacy)) return null;
    const legacyId = String(legacy.id || legacy.sessionId || '');
    const createdAt = Number(legacy.createdAt) || Date.now();
    const updatedAt = Number(legacy.updatedAt) || Number(legacy.createdAt) || createdAt;
    const messages = [];
    (Array.isArray(legacy.messages) ? legacy.messages : []).forEach(message => {
        if (!isPlainObject(message)) return;
        const role = message.role === 'user' ? 'user' : 'assistant';
        const content = typeof message.content === 'string' ? message.content : '';
        if (role === 'user') {
            if (content.trim()) messages.push({role: 'user', content: truncateText(content, MAX_MESSAGE_CHARS)});
            return;
        }
        const summary = summarizeLegacyBlocks(message.blocks);
        const text = `${content}${summary}`.trim();
        if (text) messages.push({role: 'assistant', content: truncateText(text, MAX_MESSAGE_CHARS)});
    });
    return {
        id: `legacy-${legacyId || Math.random().toString(36).slice(2, 10)}`,
        title: truncateText(legacy.title || '旧会话', 80),
        projectId: '',
        createdAt,
        updatedAt,
        turns: [],
        messages,
        legacy: true
    };
};

/**
 * 把旧版 `skyeditor-agent-sessions-v1` 迁移到 v2 会话。
 * - 原键保留，写迁移标记（retainUntil = now + 30 天）
 * - 迁移失败不阻塞：返回 {migrated: 0, error}，不写标记、不动旧键
 * @param {{storage?: Storage, store?: object, now?: number}} [options]
 */
export const migrateLegacySessions = async ({storage, store, now = Date.now()} = {}) => {
    const target = getStorageLike(storage);
    if (!target) return {migrated: 0, reason: 'no_storage'};
    const existingMarker = readJson(target, MIGRATION_MARKER_KEY);
    if (existingMarker.value && existingMarker.value.version === 1) {
        return {migrated: 0, skipped: true, marker: existingMarker.value};
    }
    const legacy = readJson(target, LEGACY_SESSIONS_KEY);
    if (!legacy.found) return {migrated: 0, reason: 'no_legacy'};
    if (legacy.error) {
        return {migrated: 0, error: legacy.error.message || String(legacy.error)};
    }
    const rawList = Array.isArray(legacy.value)
        ? legacy.value
        : (isPlainObject(legacy.value) && Array.isArray(legacy.value.sessions) ? legacy.value.sessions : null);
    if (!rawList) {
        return {migrated: 0, error: '旧会话数据形状不可用'};
    }
    const migrated = rawList.map(migrateLegacySession).filter(Boolean);
    if (store) {
        const existing = await store.load();
        const merged = new Map();
        (existing ? existing.sessions : []).forEach(session => merged.set(session.id, session));
        migrated.forEach(session => {
            if (!merged.has(session.id)) merged.set(session.id, session);
        });
        const saved = await store.save(merged, {});
        if (!saved) return {migrated: 0, error: '写入新会话存储失败'};
    }
    const marker = {
        version: 1,
        migratedAt: now,
        retainUntil: now + LEGACY_RETAIN_MS,
        sources: [LEGACY_SESSIONS_KEY, LEGACY_LAST_SESSION_KEY],
        migratedCount: migrated.length
    };
    try {
        target.setItem(MIGRATION_MARKER_KEY, JSON.stringify(marker));
    } catch (error) {
        // 标记写不进去也不影响已迁移的数据；下次启动会再检查（新库已存在同 id 会跳过）
    }
    return {migrated: migrated.length, sessions: migrated, marker};
};

/**
 * 迁移保留期（30 天）到期后清理旧键
 * @param {{storage?: Storage, now?: number}} [options]
 */
export const cleanupLegacySessions = ({storage, now = Date.now()} = {}) => {
    const target = getStorageLike(storage);
    if (!target) return {removed: false, reason: 'no_storage'};
    const marker = readJson(target, MIGRATION_MARKER_KEY);
    if (!marker.value || marker.value.version !== 1) return {removed: false, reason: 'no_marker'};
    const retainUntil = Number(marker.value.retainUntil) || 0;
    if (now < retainUntil) return {removed: false, reason: 'retained', retainUntil};
    try {
        target.removeItem(LEGACY_SESSIONS_KEY);
        target.removeItem(LEGACY_LAST_SESSION_KEY);
        target.removeItem(MIGRATION_MARKER_KEY);
    } catch (error) {
        return {removed: false, reason: 'error', error: error.message || String(error)};
    }
    return {removed: true};
};

/* ── Kernel 持久化桥 ─────────────────────────────────────── */

const toKernelSession = stored => ({
    id: stored.id,
    title: stored.title || '',
    projectId: stored.projectId || '',
    workspaceProjectId: stored.workspaceProjectId || '',
    permissionMode: stored.permissionMode || '',
    createdAt: stored.createdAt || Date.now(),
    updatedAt: stored.updatedAt || Date.now(),
    turns: Array.isArray(stored.turns) ? stored.turns.slice() : [],
    messages: Array.isArray(stored.messages) ? stored.messages.slice() : [],
    ...(stored.usage ? {usage: stored.usage} : {}),
    ...(stored.stats ? {stats: normalizeSessionStats(stored.stats)} : {}),
    ...(stored.pinned ? {pinned: true} : {}),
    ...(stored.archived ? {archived: true} : {}),
    ...(stored.legacy ? {legacy: true} : {})
});

/**
 * @param {{kernel: object, store: object, getUsage?: (sessionId: string) => object|null}} options
 */
export const createSessionPersistence = ({kernel, store, getUsage} = {}) => {
    if (!kernel) throw new Error('createSessionPersistence 需要 kernel');
    if (!store) throw new Error('createSessionPersistence 需要 store');

    const injectSession = stored => {
        if (!stored || !stored.id) return null;
        const existing = kernel.getSession(stored.id);
        if (existing) {
            if (!Array.isArray(existing.messages)) existing.messages = [];
            return existing;
        }
        const session = toKernelSession(stored);
        kernel.sessions.set(session.id, session);
        return session;
    };

    return {
        store,
        /** 把持久化会话放回 kernel（已存在的跳过，不覆盖内存里的新消息） */
        async restore() {
            const loaded = await store.load();
            if (!loaded) return {restored: 0, sessions: []};
            let restored = 0;
            loaded.sessions.forEach(stored => {
                if (!kernel.getSession(stored.id)) {
                    injectSession(stored);
                    restored += 1;
                }
            });
            return {restored, sessions: loaded.sessions};
        },
        /** 最近更新的会话（已注入 kernel） */
        async latest() {
            const loaded = await store.load();
            if (!loaded || loaded.sessions.length === 0) return null;
            const sorted = loaded.sessions.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
            return injectSession(sorted[0]);
        },
        async loadSession(sessionId) {
            const loaded = await store.load();
            if (!loaded) return null;
            const stored = loaded.sessions.find(session => session.id === sessionId);
            return stored ? injectSession(stored) : null;
        },
        /** 列出全部持久化会话（按 updatedAt 倒序；不注入 kernel） */
        async list() {
            const loaded = await store.load();
            if (!loaded) return [];
            return loaded.sessions
                .slice()
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        },
        /** 永久删除一个会话（内存 + 存储） */
        async remove(sessionId) {
            if (!sessionId) return false;
            if (typeof kernel.sessions.delete === 'function') kernel.sessions.delete(sessionId);
            const loaded = await store.load();
            const merged = new Map();
            (loaded ? loaded.sessions : []).forEach(session => merged.set(session.id, session));
            merged.delete(sessionId);
            return store.save(merged, {});
        },
        /** 保存指定会话（其余会话保留原记录），同时写入 meter 的会话用量快照 */
        async save(sessionId) {
            const loaded = await store.load();
            const merged = new Map();
            (loaded ? loaded.sessions : []).forEach(session => merged.set(session.id, session));
            const target = sessionId ? kernel.getSession(sessionId) : null;
            if (target) {
                const usage = typeof getUsage === 'function' ? getUsage(sessionId) : null;
                const serialized = serializeSession(
                    {...target, updatedAt: target.updatedAt || Date.now()},
                    {usage: usage || target.usage}
                );
                if (serialized) merged.set(serialized.id, serialized);
            }
            return store.save(merged, {});
        },
        /** 不等待结果的保存（对话流收尾时调用） */
        scheduleSave(sessionId) {
            return Promise.resolve()
                .then(() => this.save(sessionId))
                .catch(() => false);
        }
    };
};

/* ── 会话 → 对话页消息视图 ───────────────────────────────── */

const summarizeResult = value => {
    try {
        const text = typeof value === 'string' ? value : JSON.stringify(value);
        const safe = typeof text === 'string' ? text : String(text);
        return safe.length > 320 ? `${safe.slice(0, 320)}…` : safe;
    } catch (error) {
        return String(value);
    }
};

/**
 * 把持久化 / kernel 会话消息还原成对话页消息列表。
 * 消息类型：user / assistant / tool（工具卡）/ ui（生成式 UI 卡，来自 ui.render 工具结果）
 * @param {object} session
 * @returns {Array<object>}
 */
export const sessionToChatView = session => {
    const messages = session && Array.isArray(session.messages) ? session.messages : [];
    const view = [];
    let seq = 0;
    const nextId = prefix => `${prefix}-r${seq++}`;
    const argsById = new Map();
    messages.forEach(message => {
        if (message && message.role === 'assistant' && Array.isArray(message.toolCalls)) {
            message.toolCalls.forEach(call => {
                if (call && call.id) argsById.set(call.id, call.arguments || '');
            });
        }
    });
    messages.forEach(message => {
        if (!message || typeof message !== 'object') return;
        if (message.role === 'user') {
            const attachments = sanitizeAttachments(message.attachments);
            const imageUrls = (sanitizeContentParts(message.contentParts) || [])
                .filter(part => part.type === 'image_url')
                .map(part => part.image_url.url);
            let imageIndex = 0;
            const viewAttachments = attachments.map(att => {
                if (att.kind === 'image' && imageUrls[imageIndex]) {
                    const preview = imageUrls[imageIndex];
                    imageIndex += 1;
                    return {...att, preview};
                }
                return att;
            });
            view.push({
                id: nextId('u'),
                role: 'user',
                content: message.content || '',
                ...(viewAttachments.length > 0 ? {attachments: viewAttachments} : {}),
                ...(Number(message.createdAt) > 0 ? {createdAt: Number(message.createdAt)} : {})
            });
            return;
        }
        if (message.role === 'assistant') {
            const hasContent = typeof message.content === 'string' && message.content.trim() !== '';
            const hasReasoning = typeof message.reasoning === 'string' && message.reasoning.trim() !== '';
            // R40：仅工具步骤的 assistant 也可能带 reasoning，保留它用于正文中的「思考」片段
            if (hasContent || hasReasoning) {
                view.push({
                    id: nextId('a'),
                    role: 'assistant',
                    content: message.content || '',
                    ...(hasReasoning ? {reasoning: message.reasoning} : {}),
                    ...(Number(message.thinkMs) > 0 ? {thinkMs: Number(message.thinkMs)} : {}),
                    ...(Number(message.finishedAt) > 0 ? {finishedAt: Number(message.finishedAt)} : {}),
                    ...(normalizeUsage(message.usage) ? {usage: normalizeUsage(message.usage)} : {}),
                    ...(typeof message.provider === 'string' && message.provider ? {provider: message.provider} : {}),
                    ...(typeof message.model === 'string' && message.model ? {model: message.model} : {})
                });
            }
            return;
        }
        if (message.role === 'tool') {
            const rawName = message.toolName || message.name || '';
            const name = rawName.replace('__', '.') || rawName;
            const item = {
                id: nextId('t'),
                role: 'tool',
                toolCallId: message.toolCallId || '',
                name,
                args: argsById.get(message.toolCallId) || '',
                status: 'done',
                result: '',
                code: ''
            };
            let parsed = null;
            try {
                parsed = JSON.parse(message.content || '');
            } catch (error) {
                parsed = null;
            }
            if (parsed && typeof parsed === 'object') {
                item.status = parsed.ok ? 'done' : 'error';
                item.code = parsed.error && parsed.error.code ? parsed.error.code : '';
                item.result = summarizeResult(parsed);
                // R18：保留结构化结果供询问卡片 / 项目卡片在会话恢复后继续显示
                item.rawResult = parsed;
                view.push(item);
                if (parsed.ok && parsed.ui && typeof parsed.ui === 'object' && parsed.ui.type) {
                    view.push({
                        id: nextId('ui'),
                        role: 'ui',
                        component: parsed.ui,
                        result: null,
                        busyActionId: null,
                        pendingConfirm: null
                    });
                }
                return;
            }
            item.result = summarizeResult(message.content || '');
            view.push(item);
        }
    });
    return view;
};