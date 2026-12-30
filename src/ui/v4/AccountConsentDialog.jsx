/**
 * Agent 账号授权确认（v4）
 * 对齐 PointerE 的「先登录 → 再确认授权」流程：登录由编辑器统一登录窗口负责，
 * 这里只做 Agent 自己的授权范围确认。在用户点击「允许授权」前，不会读取或使用账号凭证。
 */
import React, { useEffect, useState } from 'react';
import { t } from '../../i18n/index.js';
import { Icon } from './primitives.jsx';
import { accountDisplayName, accountInitial } from './agentAccount.js';

export default function AccountConsentDialog({
    profile,
    error,
    onAllow,
    onCancel
}) {
    const [avatarBroken, setAvatarBroken] = useState(false);
    const avatar = (profile && profile.avatar) || '';
    const name = accountDisplayName(profile) || t('创客次元用户');
    const initial = accountInitial(profile) || 'C';

    useEffect(() => {
        setAvatarBroken(false);
    }, [avatar]);

    useEffect(() => {
        const onKey = e => {
            if (e.key === 'Escape') {
                e.preventDefault();
                if (typeof onCancel === 'function') onCancel();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onCancel]);

    if (!profile) return null;

    return (
        <div
            className="sag-account-auth-mask"
            role="presentation"
            data-testid="sag-account-auth-mask"
        >
            <div
                className="sag-account-auth-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="sag-account-auth-title"
                data-testid="sag-account-auth-dialog"
            >
                <div className="sag-account-auth-head">
                    <span className="sag-account-auth-ico" aria-hidden="true">
                        <Icon name="shieldCheck" size={18} />
                    </span>
                    <div className="sag-account-auth-head-text">
                        <div className="sag-account-auth-title" id="sag-account-auth-title">
                            {t('允许 SKY Agent 使用创客次元账号？')}
                        </div>
                        <div className="sag-account-auth-sub">{t('授权一次后，Agent 才能使用你的账号凭证')}</div>
                    </div>
                </div>

                <div className="sag-account-auth-card" data-testid="sag-account-auth-account">
                    <span className="sag-account-auth-avatar" aria-hidden="true">
                        {avatar && !avatarBroken ? (
                            <img
                                src={avatar}
                                alt=""
                                draggable={false}
                                onError={() => setAvatarBroken(true)}
                            />
                        ) : (
                            <span>{initial}</span>
                        )}
                    </span>
                    <span className="sag-account-auth-info">
                        <span className="sag-account-auth-name">{name}</span>
                        <span className="sag-account-auth-provider">{t('创客次元账号')}</span>
                    </span>
                    <span className="sag-account-auth-badge">{t('当前编辑器账号')}</span>
                </div>

                <div className="sag-account-auth-desc">
                    {t('授权后，SKY Agent 可以读取你的创客次元账号资料，并在你使用相关功能时调用账号凭证。凭证只保存在本机，你可以随时在左下角账号菜单中撤销授权。')}
                </div>

                <ul className="sag-account-auth-scope">
                    <li>
                        <Icon name="user" size={13} />
                        <span>{t('读取账号资料（头像、名称、账号 ID）')}</span>
                    </li>
                    <li>
                        <Icon name="key" size={13} />
                        <span>{t('使用账号凭证访问创客次元服务')}</span>
                    </li>
                </ul>

                {error ? (
                    <div className="sag-account-auth-error" role="alert">{error}</div>
                ) : null}

                <div className="sag-account-auth-actions">
                    <button
                        type="button"
                        className="sag-btn sag-btn--ghost"
                        data-testid="sag-account-auth-cancel"
                        onClick={() => { if (typeof onCancel === 'function') onCancel(); }}
                    >
                        {t('取消')}
                    </button>
                    <button
                        type="button"
                        className="sag-btn sag-btn--primary"
                        data-testid="sag-account-auth-allow"
                        onClick={() => { if (typeof onAllow === 'function') onAllow(); }}
                    >
                        {t('允许授权')}
                    </button>
                </div>
            </div>
        </div>
    );
}