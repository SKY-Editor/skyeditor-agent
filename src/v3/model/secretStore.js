/**
 * 密钥存储（R1 / R11 持久化）
 * ---------------------------------------------------------------------------
 * 保护要求：密钥只留在本机，不写项目文件、不进日志/上下文。
 * - Electron 桌面宿主：window.skyAgentHost.secrets（主进程 safeStorage 加密落盘）；
 * - 浏览器环境：localStorage 持久化（刷新、关闭重开都保留），并按需从旧版
 *   sessionStorage 迁移，避免升级后已填的 Key 丢失。
 * ---------------------------------------------------------------------------
 */

export class MemorySecretStore {
    constructor(initial = {}) {
        this.values = new Map(Object.entries(initial));
    }

    set(ref, value) {
        if (!ref) throw new Error('密钥引用不能为空');
        this.values.set(ref, String(value));
        return true;
    }

    get(ref) {
        return this.values.get(ref) || null;
    }

    has(ref) {
        return this.values.has(ref);
    }

    delete(ref) {
        return this.values.delete(ref);
    }
}

export class SessionStorageSecretStore {
    constructor(storage) {
        this.storage = storage || (typeof window !== 'undefined' ? window.sessionStorage : null);
        if (!this.storage) throw new Error('当前环境没有 sessionStorage');
    }

    key(ref) {
        return `sky-agent-secret:${ref}`;
    }

    set(ref, value) {
        if (!ref) throw new Error('密钥引用不能为空');
        this.storage.setItem(this.key(ref), String(value));
        return true;
    }

    get(ref) {
        return this.storage.getItem(this.key(ref));
    }

    has(ref) {
        return this.storage.getItem(this.key(ref)) !== null;
    }

    delete(ref) {
        this.storage.removeItem(this.key(ref));
    }
}

/**
 * 浏览器本地持久化密钥存储（R11）：localStorage 落盘，刷新/重开窗口不丢。
 * 首次创建时把旧版 sessionStorage 里的 sky-agent-secret:* 自动迁移过来。
 */
export class LocalStorageSecretStore {
    constructor(storage) {
        this.storage = storage || (typeof window !== 'undefined' ? window.localStorage : null);
        if (!this.storage) throw new Error('当前环境没有 localStorage');
        this.migrateFromSession();
    }

    key(ref) {
        return `sky-agent-secret:${ref}`;
    }

    migrateFromSession() {
        try {
            if (typeof window === 'undefined' || !window.sessionStorage) return;
            const session = window.sessionStorage;
            const keys = [];
            for (let i = 0; i < session.length; i += 1) {
                const k = session.key(i);
                if (k && k.indexOf('sky-agent-secret:') === 0) keys.push(k);
            }
            keys.forEach(k => {
                try {
                    if (this.storage.getItem(k) === null) {
                        const value = session.getItem(k);
                        if (value !== null) this.storage.setItem(k, value);
                    }
                    // 迁移或已存在后清掉旧副本，避免用户删除密钥后下次启动又被旧 session 值复活
                    session.removeItem(k);
                } catch (error) { /* 单条迁移失败不阻塞 */ }
            });
        } catch (error) { /* sessionStorage 不可用时忽略 */ }
    }

    removeSessionCopy(ref) {
        try {
            if (typeof window !== 'undefined' && window.sessionStorage) {
                window.sessionStorage.removeItem(this.key(ref));
            }
        } catch (error) { /* ignore */ }
    }

    set(ref, value) {
        if (!ref) throw new Error('密钥引用不能为空');
        this.storage.setItem(this.key(ref), String(value));
        this.removeSessionCopy(ref);
        return true;
    }

    get(ref) {
        return this.storage.getItem(this.key(ref));
    }

    has(ref) {
        return this.storage.getItem(this.key(ref)) !== null;
    }

    delete(ref) {
        this.storage.removeItem(this.key(ref));
        this.removeSessionCopy(ref);
    }
}

/**
 * Electron 宿主密钥存储（R5）：通过 window.skyAgentHost.secrets 读写（主进程 safeStorage 加密落盘）。
 * IPC 是异步的，而模型适配层读取密钥是同步的：
 *   - get/has 读内存缓存；启动时由宿主调用 hydrate(refs) 把需要的密钥预加载进缓存
 *   - set/delete 同步更新缓存并异步写回宿主
 */
export class SkyAgentHostSecretStore {
    constructor(host) {
        this.host = host && host.secrets ? host.secrets : host;
        if (!this.host || typeof this.host.get !== 'function' || typeof this.host.set !== 'function') {
            throw new Error('SkyAgentHostSecretStore 需要 secrets.get/set');
        }
        this.values = new Map();
    }

    set(ref, value) {
        if (!ref) throw new Error('密钥引用不能为空');
        const text = String(value);
        this.values.set(ref, text);
        try {
            const result = this.host.set(ref, text);
            if (result && typeof result.catch === 'function') result.catch(() => {});
        } catch (error) {
            // 宿主写入失败时至少保留内存缓存
        }
        return true;
    }

    get(ref) {
        return this.values.has(ref) ? this.values.get(ref) : null;
    }

    has(ref) {
        return this.values.has(ref);
    }

    delete(ref) {
        const existed = this.values.delete(ref);
        try {
            if (typeof this.host.delete === 'function') {
                const result = this.host.delete(ref);
                if (result && typeof result.catch === 'function') result.catch(() => {});
            }
        } catch (error) {
            // ignore
        }
        return existed;
    }

    /**
     * 从宿主预加载密钥到内存缓存
     * @param {string[]} refs
     * @returns {Promise<number>} 缓存里的密钥数量
     */
    async hydrate(refs = []) {
        for (const ref of refs) {
            if (!ref || this.values.has(ref)) continue;
            try {
                const value = await this.host.get(ref);
                if (typeof value === 'string' && value) this.values.set(ref, value);
            } catch (error) {
                // 单条密钥读取失败不阻塞其它密钥
            }
        }
        return this.values.size;
    }
}

/**
 * 按运行环境选择默认实现
 * @param {{kind?: 'memory'|'session'|'local'|'skyAgentHost', secrets?: object, storage?: Storage, host?: object}} [options]
 */
export const createSecretStore = ({kind = 'memory', secrets = {}, storage, host} = {}) => {
    if (kind === 'skyAgentHost') {
        let runtimeHost = host;
        if (!runtimeHost) {
            try {
                if (typeof window !== 'undefined' && window.skyAgentHost) runtimeHost = window.skyAgentHost;
            } catch (error) {
                runtimeHost = null;
            }
        }
        if (runtimeHost && runtimeHost.secrets) {
            try {
                return new SkyAgentHostSecretStore(runtimeHost);
            } catch (error) {
                // 回退内存
            }
        }
        return new MemorySecretStore(secrets);
    }
    if (kind === 'local' || kind === 'session') {
        // R11：浏览器环境统一升级为 localStorage 持久化；旧调用方仍传 'session' 也能穿透生效，
        // 并自动把旧的 sessionStorage 密钥迁移过来；localStorage 不可用时退回 sessionStorage/内存。
        try {
            return new LocalStorageSecretStore(storage);
        } catch (error) {
            if (kind === 'session') {
                try {
                    return new SessionStorageSecretStore(storage);
                } catch (fallbackError) {
                    return new MemorySecretStore(secrets);
                }
            }
            return new MemorySecretStore(secrets);
        }
    }
    return new MemorySecretStore(secrets);
};
