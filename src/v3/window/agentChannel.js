/**
 * 多窗口通道（R5）
 * ---------------------------------------------------------------------------
 * 作用（对应规划 10.3 / 10.4）：
 *   - 窗口在线状态（presence）+ 心跳，按 windowId 最小者选 leader
 *   - 会话聊天锁：同一会话同一时刻只允许一个窗口发送（后发者被拦截）
 *   - revision 广播：写能力提交后把新 revision 通知其它窗口
 *   - session-summary 广播：会话摘要同步
 *   - roundTrip()：测量跨窗口消息往返延迟（验收：< 200ms）
 *
 * Transport：
 *   - 浏览器降级：BroadcastChannel('sky-agent')
 *   - Electron：window.skyAgentHost（主进程 session:broadcast 转发到其它窗口）
 *   - 测试：内存 hub
 * ---------------------------------------------------------------------------
 */

export const AGENT_CHANNEL_NAME = 'sky-agent';
export const AGENT_CHANNEL_KIND = 'agent-channel';
export const DEFAULT_HEARTBEAT_MS = 2000;
export const DEFAULT_PEER_TIMEOUT_MS = 6000;
export const DEFAULT_LOCK_TTL_MS = 30000;

/**
 * BroadcastChannel 传输（浏览器标签页之间）
 * @param {{name?: string, BroadcastChannelImpl?: Function}} [options]
 */
export const createBroadcastTransport = ({name = AGENT_CHANNEL_NAME, BroadcastChannelImpl} = {}) => {
    let Impl = BroadcastChannelImpl;
    if (!Impl) {
        try {
            if (typeof globalThis !== 'undefined' && typeof globalThis.BroadcastChannel === 'function') {
                Impl = globalThis.BroadcastChannel;
            }
        } catch (error) {
            Impl = null;
        }
    }
    if (!Impl) throw new Error('当前环境没有 BroadcastChannel');
    const channel = new Impl(name);
    const handlers = new Set();
    channel.onmessage = event => {
        handlers.forEach(handler => {
            try {
                handler(event && event.data);
            } catch (error) {
                // 单个监听器异常不影响其它监听器
            }
        });
    };
    return {
        kind: 'broadcast',
        channelName: name,
        post(message) {
            try {
                channel.postMessage(message);
            } catch (error) {
                // ignore
            }
        },
        subscribe(handler) {
            handlers.add(handler);
            return () => handlers.delete(handler);
        },
        close() {
            handlers.clear();
            try {
                channel.close();
            } catch (error) {
                // ignore
            }
        }
    };
};

/**
 * Electron skyAgentHost 传输：通过主进程把消息转发到其它编辑器窗口
 * @param {{invoke: Function, on: Function}} host window.skyAgentHost
 */
export const createSkyAgentHostTransport = host => {
    if (!host || typeof host.invoke !== 'function' || typeof host.on !== 'function') {
        throw new Error('skyAgentHost 缺少 invoke / on');
    }
    const handlers = new Set();
    const off = host.on(message => {
        handlers.forEach(handler => {
            try {
                handler(message);
            } catch (error) {
                // ignore
            }
        });
    });
    return {
        kind: 'skyAgentHost',
        post(message) {
            try {
                Promise.resolve(host.invoke('session:broadcast', message)).catch(() => {});
            } catch (error) {
                // ignore
            }
        },
        subscribe(handler) {
            handlers.add(handler);
            return () => handlers.delete(handler);
        },
        close() {
            handlers.clear();
            if (typeof off === 'function') off();
        }
    };
};

/**
 * 内存 hub 传输（测试用）：同一 hub 上创建的 transport 互相转发（不投递给自己）
 */
export const createMemoryTransportHub = () => {
    const transports = new Set();
    const hub = {
        createTransport() {
            const handlers = new Set();
            const entry = {
                kind: 'memory',
                _deliver(message) {
                    // 模拟真实通道的异步投递，避免同步递归
                    Promise.resolve().then(() => {
                        handlers.forEach(handler => {
                            try {
                                handler(message);
                            } catch (error) {
                                // ignore
                            }
                        });
                    });
                },
                post(message) {
                    transports.forEach(other => {
                        if (other !== entry) other._deliver(message);
                    });
                },
                subscribe(handler) {
                    handlers.add(handler);
                    return () => handlers.delete(handler);
                },
                close() {
                    handlers.clear();
                    transports.delete(entry);
                }
            };
            transports.add(entry);
            return entry;
        },
        size() {
            return transports.size;
        }
    };
    return hub;
};

/**
 * 根据运行环境选默认传输：skyAgentHost（Electron）→ BroadcastChannel（浏览器）→ null
 * @param {{name?: string, host?: object}} [options]
 */
export const createDefaultTransport = ({name = AGENT_CHANNEL_NAME, host} = {}) => {
    let runtimeHost = host;
    if (!runtimeHost) {
        try {
            if (typeof window !== 'undefined' && window.skyAgentHost) runtimeHost = window.skyAgentHost;
        } catch (error) {
            runtimeHost = null;
        }
    }
    if (runtimeHost && typeof runtimeHost.invoke === 'function' && typeof runtimeHost.on === 'function') {
        try {
            return createSkyAgentHostTransport(runtimeHost);
        } catch (error) {
            // 回退 BroadcastChannel
        }
    }
    try {
        return createBroadcastTransport({name});
    } catch (error) {
        return null;
    }
};

let pingSeq = 0;

/**
 * @param {object} options
 * @param {string} [options.windowId]
 * @param {object} [options.transport]
 * @param {string} [options.name]
 * @param {number} [options.heartbeatMs] 0 表示不自动心跳（测试）
 * @param {number} [options.peerTimeoutMs]
 * @param {number} [options.lockTtlMs]
 * @param {() => number} [options.now]
 */
export const createAgentChannel = ({
    windowId,
    transport,
    name = AGENT_CHANNEL_NAME,
    heartbeatMs = DEFAULT_HEARTBEAT_MS,
    peerTimeoutMs = DEFAULT_PEER_TIMEOUT_MS,
    lockTtlMs = DEFAULT_LOCK_TTL_MS,
    now = () => Date.now()
} = {}) => {
    const id = windowId || `win-${Math.random().toString(36).slice(2, 10)}`;
    let tx = transport || null;
    if (!tx) tx = createDefaultTransport({name});

    const peers = new Map(); // windowId → {windowId, lastSeen}
    const listeners = new Map(); // type → Set<handler>
    const locks = new Map(); // sessionId → {owner, grantedAt, expiresAt}
    const pendingPings = new Map(); // pingId → {resolve, sentAt, timer}
    let remoteRevision = null; // {revision, projectKey, from, ts}
    let localRevision = 0;
    let started = false;
    let unsubscribeTransport = null;
    let heartbeatTimer = null;
    let pruneTimer = null;

    const emit = (type, payload) => {
        const set = listeners.get(type);
        if (!set) return;
        set.forEach(handler => {
            try {
                handler(payload);
            } catch (error) {
                // 监听器异常隔离
            }
        });
    };

    const onPeerAlive = (from, ts) => {
        if (!from || from === id) return false;
        const existing = peers.get(from);
        const next = {windowId: from, lastSeen: now(), ts: typeof ts === 'number' ? ts : now()};
        peers.set(from, next);
        return !existing;
    };

    const aliveWindowIds = () => {
        const t = now();
        const ids = [id];
        peers.forEach(peer => {
            if (!peerTimeoutMs || t - peer.lastSeen <= peerTimeoutMs) ids.push(peer.windowId);
        });
        return ids.sort();
    };

    const pruneExpired = () => {
        const t = now();
        let changed = false;
        const left = [];
        peers.forEach((peer, peerId) => {
            if (peerTimeoutMs && t - peer.lastSeen > peerTimeoutMs) {
                peers.delete(peerId);
                left.push(peerId);
                changed = true;
            }
        });
        if (left.length > 0) {
            // 离线窗口持有的锁一并释放，并通知 UI（否则界面会一直显示「另一窗口正在回复」）
            locks.forEach((lock, sessionId) => {
                if (left.includes(lock.owner)) {
                    locks.delete(sessionId);
                    emit('chat-release', {sessionId, owner: lock.owner, from: lock.owner, reason: 'timeout'});
                }
            });
        }
        // 超时锁释放
        locks.forEach((lock, sessionId) => {
            if (lock.expiresAt <= t) locks.delete(sessionId);
        });
        if (changed) {
            left.forEach(peerId => emit('peer-left', {windowId: peerId}));
            emit('peers', {peers: getPeers()});
        }
        return left;
    };

    const post = (type, payload, {to} = {}) => {
        if (!tx) return false;
        const envelope = {
            kind: AGENT_CHANNEL_KIND,
            type,
            from: id,
            ts: now(),
            ...(to ? {to} : {}),
            payload: payload === undefined ? null : payload
        };
        tx.post(envelope);
        return true;
    };

    const handleMessage = message => {
        if (!message || typeof message !== 'object') return;
        if (message.kind !== AGENT_CHANNEL_KIND) return;
        const from = message.from;
        if (!from || from === id) return;
        if (message.to && message.to !== id) return;
        onPeerAlive(from, message.ts);
        const payload = message.payload || {};
        switch (message.type) {
            case 'hello': {
                // 用定向 heartbeat 回应，避免 hello 互相触发形成回环
                post('heartbeat', {}, {to: from});
                emit('peer-joined', {windowId: from});
                emit('peers', {peers: getPeers()});
                break;
            }
            case 'heartbeat':
            case 'pong-peer':
                break;
            case 'bye': {
                peers.delete(from);
                locks.forEach((lock, sessionId) => {
                    if (lock.owner === from) {
                        locks.delete(sessionId);
                        emit('chat-release', {sessionId, owner: from, from, reason: 'bye'});
                    }
                });
                emit('peer-left', {windowId: from});
                emit('peers', {peers: getPeers()});
                break;
            }
            case 'chat-lock': {
                if (payload.sessionId) {
                    locks.set(payload.sessionId, {
                        owner: from,
                        grantedAt: now(),
                        expiresAt: now() + lockTtlMs
                    });
                    emit('chat-lock', {sessionId: payload.sessionId, owner: from, from});
                }
                break;
            }
            case 'chat-release': {
                const lock = payload.sessionId ? locks.get(payload.sessionId) : null;
                if (lock && lock.owner === from) locks.delete(payload.sessionId);
                emit('chat-release', {sessionId: payload.sessionId || '', owner: from, from});
                break;
            }
            case 'revision': {
                remoteRevision = {
                    revision: Number(payload.revision) || 0,
                    projectKey: String(payload.projectKey || ''),
                    from,
                    ts: message.ts || now()
                };
                emit('revision', {...remoteRevision});
                break;
            }
            case 'session-summary': {
                emit('session-summary', {...payload, from});
                break;
            }
            case 'ping': {
                post('pong', {pingId: payload.pingId, sentAt: payload.sentAt}, {to: from});
                break;
            }
            case 'pong': {
                const pending = payload.pingId ? pendingPings.get(payload.pingId) : null;
                if (pending) {
                    pendingPings.delete(payload.pingId);
                    if (pending.timer) clearTimeout(pending.timer);
                    pending.resolve({
                        ok: true,
                        latencyMs: Math.max(0, now() - pending.sentAt),
                        from
                    });
                }
                emit('pong', {pingId: payload.pingId, from});
                break;
            }
            default:
                break;
        }
    };

    const getPeers = () => {
        const t = now();
        const list = [];
        peers.forEach(peer => {
            if (peerTimeoutMs && t - peer.lastSeen > peerTimeoutMs) return;
            list.push({windowId: peer.windowId, lastSeen: peer.lastSeen});
        });
        return list.sort((a, b) => (a.windowId < b.windowId ? -1 : (a.windowId > b.windowId ? 1 : 0)));
    };

    const leaderId = () => aliveWindowIds()[0];

    const cleanLocks = () => {
        const t = now();
        locks.forEach((lock, sessionId) => {
            const ownerAlive = lock.owner === id ||
                (!peerTimeoutMs || t - ((peers.get(lock.owner) || {}).lastSeen || 0) <= peerTimeoutMs);
            if (lock.expiresAt <= t || !ownerAlive) locks.delete(sessionId);
        });
    };

    const channel = {
        windowId: id,
        get transport() {
            return tx;
        },
        get started() {
            return started;
        },
        start() {
            if (started) return channel;
            if (!tx) return channel;
            started = true;
            unsubscribeTransport = tx.subscribe(handleMessage);
            post('hello', {windowId: id});
            emit('peers', {peers: getPeers()});
            if (heartbeatMs > 0) {
                heartbeatTimer = setInterval(() => post('heartbeat', {}), heartbeatMs);
                if (heartbeatTimer && typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();
            }
            const pruneEvery = peerTimeoutMs > 0 ? Math.max(250, Math.min(Math.floor(peerTimeoutMs / 2), 2000)) : 1000;
            pruneTimer = setInterval(pruneExpired, pruneEvery);
            if (pruneTimer && typeof pruneTimer.unref === 'function') pruneTimer.unref();
            return channel;
        },
        stop() {
            if (!started) {
                if (tx) tx.close();
                return;
            }
            post('bye', {});
            started = false;
            if (heartbeatTimer) clearInterval(heartbeatTimer);
            if (pruneTimer) clearInterval(pruneTimer);
            heartbeatTimer = null;
            pruneTimer = null;
            pendingPings.forEach(pending => {
                if (pending.timer) clearTimeout(pending.timer);
                pending.resolve({ok: false, timeout: true, cancelled: true});
            });
            pendingPings.clear();
            if (typeof unsubscribeTransport === 'function') unsubscribeTransport();
            unsubscribeTransport = null;
            if (tx) tx.close();
        },
        on(type, handler) {
            if (typeof handler !== 'function') return () => {};
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(handler);
            return () => channel.off(type, handler);
        },
        off(type, handler) {
            const set = listeners.get(type);
            if (set) set.delete(handler);
        },
        send,
        getPeers,
        leaderId,
        isLeader: () => leaderId() === id,
        /** 手动清理超时 peer / 锁（定时器也会调用；测试可直接调用） */
        tick: pruneExpired,
        getRevisionState: () => ({
            localRevision,
            remote: remoteRevision ? {...remoteRevision} : null
        }),
        getChatLocks: () => {
            cleanLocks();
            const output = {};
            locks.forEach((lock, sessionId) => {
                output[sessionId] = {owner: lock.owner, expiresAt: lock.expiresAt};
            });
            return output;
        }
    };

    function send(type, payload, options = {}) {
        return post(type, payload, options);
    }

    /**
     * 广播本地项目修订号
     * @param {number} revision
     * @param {{projectKey?: string}} [options]
     */
    channel.announceRevision = (revision, {projectKey = ''} = {}) => {
        localRevision = Number(revision) || 0;
        post('revision', {revision: localRevision, projectKey});
    };

    /**
     * 申请会话聊天锁：同一会话已有其它窗口在回复时返回 false（后发者被拦截）
     * @param {string} sessionId
     */
    channel.acquireChatLock = sessionId => {
        if (!sessionId) return true;
        cleanLocks();
        const lock = locks.get(sessionId);
        if (lock && lock.owner !== id) return false;
        locks.set(sessionId, {owner: id, grantedAt: now(), expiresAt: now() + lockTtlMs});
        post('chat-lock', {sessionId});
        emit('chat-lock', {sessionId, owner: id, from: id, local: true});
        return true;
    };

    channel.releaseChatLock = sessionId => {
        if (!sessionId) return;
        const lock = locks.get(sessionId);
        if (lock && lock.owner === id) locks.delete(sessionId);
        post('chat-release', {sessionId});
        emit('chat-release', {sessionId, owner: id, from: id, local: true});
    };

    channel.isChatLockedByOther = sessionId => {
        cleanLocks();
        const lock = sessionId ? locks.get(sessionId) : null;
        return Boolean(lock && lock.owner !== id);
    };

    channel.getPeerBusySession = () => {
        cleanLocks();
        let busy = null;
        locks.forEach((lock, sessionId) => {
            if (lock.owner !== id && !busy) busy = {sessionId, owner: lock.owner};
        });
        return busy;
    };

    /**
     * 往返延迟探测：向任意在线 peer 发 ping，收到 pong 后返回 {ok:true, latencyMs}
     * @param {{timeoutMs?: number}} [options]
     * @returns {Promise<{ok: boolean, latencyMs?: number, from?: string, timeout?: boolean}>}
     */
    channel.roundTrip = ({timeoutMs = 2000} = {}) => new Promise(resolve => {
        if (!tx || !started) {
            resolve({ok: false, timeout: true, error: 'not_started'});
            return;
        }
        const pingId = `ping-${id}-${++pingSeq}-${now()}`;
        const sentAt = now();
        const timer = setTimeout(() => {
            if (pendingPings.has(pingId)) {
                pendingPings.delete(pingId);
                resolve({ok: false, timeout: true});
            }
        }, timeoutMs);
        // 注意：这里的超时计时器不 unref —— 它只活到 pong 或 timeoutMs，用于保证测延迟时事件循环不会提前退出
        pendingPings.set(pingId, {resolve, sentAt, timer});
        post('ping', {pingId, sentAt});
    });

    return channel;
};