/**
 * Agent 账号授权（v4）
 * ---------------------------------------------------------------------------
 * Agent 仅在获得授权时展示创客次元账号资料（头像与名称）；未授权或取消授权后
 * 一律显示默认头像与默认用户名称，不暴露创客次元的头像 / ID。使用账号凭证必须
 * 由用户显式授权：
 *   1. 编辑器未登录创客次元：先走宿主的统一登录窗口，登录成功后再进入授权确认；
 *   2. 编辑器已登录：仍然弹出 Agent 自己的授权确认，用户点击「允许授权」前，
 *      桥接层不会返回任何账号凭证，Agent 界面也不展示创客次元头像与 ID；
 *   3. 授权记录按创客次元账号 ID/用户名绑定，切换账号后自动失效；
 *   4. 首次打开 Agent 自动走一次（拒绝或关闭后不再重复打扰，可在左下角账号菜单重新授权）；
 *   5. 「取消授权」只撤销 Agent 侧的授权同意，不会退出编辑器的创客次元登录。
 *
 * 凭证本体保存在编辑器统一账号中心（skyeditor:accounts:v1）；这里只记录 Agent 侧
 * 的授权同意状态（sky-agent-account-grant-v1），不会复制 token。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

export const AGENT_ACCOUNT_PROVIDER_ID = 'ctspace';
export const AGENT_ACCOUNT_GRANT_KEY = 'sky-agent-account-grant-v1';
export const AGENT_ACCOUNT_ONBOARDING_KEY = 'sky-agent-account-onboarding-v1';

const readJSON = key => {
    try {
        const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
        return raw ? JSON.parse(raw) : null;
    } catch (e) {
        return null;
    }
};

const writeJSON = (key, value) => {
    try {
        if (typeof localStorage !== 'undefined') localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {
        /* 隐私模式忽略 */
    }
};

const removeKey = key => {
    try {
        if (typeof localStorage !== 'undefined') localStorage.removeItem(key);
    } catch (e) {
        /* 隐私模式忽略 */
    }
};

/** 把宿主 bridge 返回的资料统一成 UI 使用的形状 */
export function normalizeAccountProfile(profile) {
    if (!profile || typeof profile !== 'object') return null;
    const id = profile.id != null ? String(profile.id) : '';
    const username = typeof profile.username === 'string' ? profile.username : '';
    const nickname = typeof profile.nickname === 'string' ? profile.nickname : '';
    const avatar = typeof profile.avatar === 'string' ? profile.avatar : '';
    const name = (nickname || username || '').trim();
    if (!id && !username && !name) return null;
    return { id, username, nickname, name, avatar };
}

/** 授权记录绑定的账号键：优先账号 ID，退化到用户名 */
export function accountKeyOf(profile) {
    const p = normalizeAccountProfile(profile);
    if (!p) return '';
    return String(p.id || p.username || '').trim();
}

export function accountDisplayName(profile) {
    const p = normalizeAccountProfile(profile);
    if (!p) return '';
    return p.name || p.username || '';
}

export function accountInitial(profile) {
    const name = accountDisplayName(profile);
    return name ? name.trim().slice(0, 1).toUpperCase() : '';
}

export function readGrant() {
    const data = readJSON(AGENT_ACCOUNT_GRANT_KEY);
    if (!data || typeof data !== 'object') return null;
    if (data.version !== 1 || !data.accountKey) return null;
    return data;
}

export function isGrantValidFor(profile) {
    const key = accountKeyOf(profile);
    if (!key) return false;
    const grant = readGrant();
    return Boolean(grant && grant.accountKey === key);
}

export function saveGrant(profile) {
    const key = accountKeyOf(profile);
    if (!key) return null;
    const grant = {
        version: 1,
        accountKey: key,
        username: (profile && profile.username) || '',
        name: accountDisplayName(profile),
        grantedAt: Date.now()
    };
    writeJSON(AGENT_ACCOUNT_GRANT_KEY, grant);
    return grant;
}

export function revokeGrant() {
    removeKey(AGENT_ACCOUNT_GRANT_KEY);
}

export function readOnboardingDismissed(key) {
    const data = readJSON(AGENT_ACCOUNT_ONBOARDING_KEY);
    if (!data || typeof data !== 'object' || !key) return false;
    return data.dismissed && data.dismissed[key] === true;
}

export function dismissOnboarding(key) {
    if (!key) return;
    const data = readJSON(AGENT_ACCOUNT_ONBOARDING_KEY);
    const next = data && typeof data === 'object' && data.dismissed && typeof data.dismissed === 'object'
        ? { ...data, dismissed: { ...data.dismissed } }
        : { version: 1, dismissed: {} };
    next.version = 1;
    next.dismissed[key] = true;
    writeJSON(AGENT_ACCOUNT_ONBOARDING_KEY, next);
}

export function clearOnboardingDismissed(key) {
    if (!key) return;
    const data = readJSON(AGENT_ACCOUNT_ONBOARDING_KEY);
    if (!data || typeof data !== 'object' || !data.dismissed || !data.dismissed[key]) return;
    const next = { ...data, dismissed: { ...data.dismissed } };
    delete next.dismissed[key];
    writeJSON(AGENT_ACCOUNT_ONBOARDING_KEY, next);
}

function readSnapshot(bridge) {
    if (!bridge || typeof bridge.getSnapshot !== 'function') {
        return { loggedIn: false, profile: null };
    }
    try {
        const snap = bridge.getSnapshot();
        if (!snap || !snap.loggedIn) return { loggedIn: false, profile: null };
        const profile = normalizeAccountProfile(snap.profile);
        if (!profile) return { loggedIn: false, profile: null };
        return { loggedIn: true, profile };
    } catch (e) {
        return { loggedIn: false, profile: null };
    }
}

/**
 * React Hook：订阅宿主账号 bridge，管理授权确认弹窗与首次授权。
 * @param {object|null} bridge 由 scratch-gui 宿主注入
 */
export function useAgentAccount(bridge) {
    const [snapshot, setSnapshot] = useState(() => readSnapshot(bridge));
    const [, setGrantRev] = useState(0);
    const [consentOpen, setConsentOpen] = useState(false);
    const [consentProfile, setConsentProfile] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const autoKeysRef = useRef(new Set());
    const requestingRef = useRef(false);

    useEffect(() => {
        setSnapshot(readSnapshot(bridge));
        if (!bridge || typeof bridge.subscribe !== 'function') return undefined;
        let unsubscribe = null;
        try {
            unsubscribe = bridge.subscribe(() => {
                setSnapshot(readSnapshot(bridge));
            });
        } catch (e) {
            /* bridge 订阅失败不影响展示 */
        }
        return () => {
            if (typeof unsubscribe === 'function') {
                try { unsubscribe(); } catch (e) { /* ignore */ }
            }
        };
    }, [bridge]);

    const profile = snapshot.loggedIn ? snapshot.profile : null;
    const granted = profile ? isGrantValidFor(profile) : false;
    const accountKey = profile ? accountKeyOf(profile) : 'anonymous';

    const requestAuthorization = useCallback(async () => {
        if (!bridge || requestingRef.current) return false;
        requestingRef.current = true;
        setError('');
        try {
            let snap = readSnapshot(bridge);
            if (!snap.loggedIn) {
                setBusy(true);
                try {
                    if (typeof bridge.openLogin === 'function') await bridge.openLogin();
                } catch (e) {
                    setError((e && e.message) || '登录失败');
                    return false;
                } finally {
                    setBusy(false);
                }
                snap = readSnapshot(bridge);
                if (!snap.loggedIn) {
                    // 用户取消登录：记录已尝试，避免每次打开 Agent 都自动弹登录窗口
                    dismissOnboarding('anonymous');
                    return false;
                }
            }
            setSnapshot(snap);
            setConsentProfile(snap.profile);
            setConsentOpen(true);
            return true;
        } finally {
            requestingRef.current = false;
        }
    }, [bridge]);

    // 首次使用 / 切换到尚未授权的账号：自动检查一次授权
    // （已登录 → 直接弹授权确认；未登录 → 先跳编辑器统一登录窗口）
    useEffect(() => {
        if (!bridge) return;
        if (autoKeysRef.current.has(accountKey)) return;
        if (profile && granted) {
            autoKeysRef.current.add(accountKey);
            return;
        }
        if (readOnboardingDismissed(accountKey)) {
            autoKeysRef.current.add(accountKey);
            return;
        }
        autoKeysRef.current.add(accountKey);
        if (consentOpen) return;
        requestAuthorization();
    }, [bridge, accountKey, profile, granted, consentOpen, requestAuthorization]);

    const approveAuthorization = useCallback(() => {
        const target = consentProfile || snapshot.profile;
        if (!target) return false;
        saveGrant(target);
        clearOnboardingDismissed(accountKeyOf(target));
        setGrantRev(n => n + 1);
        setConsentOpen(false);
        setConsentProfile(null);
        setError('');
        return true;
    }, [consentProfile, snapshot.profile]);

    const cancelAuthorization = useCallback(() => {
        const target = consentProfile || snapshot.profile;
        const key = target ? accountKeyOf(target) : 'anonymous';
        dismissOnboarding(key);
        setConsentOpen(false);
        setConsentProfile(null);
        setError('');
    }, [consentProfile, snapshot.profile]);

    // 仅取消 Agent 的账号授权：不调用宿主 logout，编辑器仍保持创客次元登录态。
    // 同时记录该账号已取消过授权，避免下次打开 Agent 又自动弹出授权确认；
    // 用户之后可从账号菜单点击「授权使用账号」重新授权。
    const revokeAuthorization = useCallback(() => {
        const target = profile || consentProfile;
        const key = target ? accountKeyOf(target) : 'anonymous';
        revokeGrant();
        dismissOnboarding(key);
        setGrantRev(n => n + 1);
        setConsentOpen(false);
        setConsentProfile(null);
        setError('');
        return true;
    }, [profile, consentProfile]);

    // 供后续账号能力调用：未授权时绝不返回凭证（桥接层也会二次校验）
    const getCredential = useCallback(() => {
        if (!bridge || !profile || !isGrantValidFor(profile)) return null;
        if (typeof bridge.getCredential !== 'function') return null;
        try { return bridge.getCredential(); } catch (e) { return null; }
    }, [bridge, profile]);

    const authorized = Boolean(profile && granted);
    return {
        loggedIn: Boolean(profile),
        profile,
        authorized,
        // 未授权 / 取消授权后不向界面暴露创客次元头像、昵称或用户名
        displayName: authorized ? accountDisplayName(profile) : '',
        initial: authorized ? accountInitial(profile) : '',
        avatar: authorized ? ((profile && profile.avatar) || '') : '',
        granted,
        busy,
        error,
        consentOpen,
        consentProfile,
        accountKey,
        requestAuthorization,
        approveAuthorization,
        cancelAuthorization,
        revokeAuthorization,
        getCredential,
        isGrantedFor: isGrantValidFor,
        storageKeys: {
            grant: AGENT_ACCOUNT_GRANT_KEY,
            onboarding: AGENT_ACCOUNT_ONBOARDING_KEY
        }
    };
}

export default useAgentAccount;