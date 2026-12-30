/**
 * R28：Agent 对话模式（对齐 DeepSeekHarness 模式入口，仅保留 SKYEditor 需要的两个）
 * - default：默认模式，处理 Scratch 项目、代码与工作区任务
 * - creator：创造模式，用对话定制 SKYEditor / 编写插件与组合工具提示词
 * 模式选择持久化在本地，由输入框左下角模式按钮切换，并随每轮对话传给 AgentRuntime。
 */
export const CHAT_MODES = [
    {
        id: 'default',
        label: '默认模式',
        description: '处理 Scratch 项目、代码与工作区任务，按需调用检索、编辑和终端等工具。',
        icon: 'chat'
    },
    {
        id: 'creator',
        label: '创造模式',
        description: '用对话定制 SKYEditor：让 Agent 编写插件、添加新功能或界面，也能组合工具和提示词，创建自己的模式。',
        icon: 'spark'
    }
];

export const DEFAULT_CHAT_MODE = 'default';
export const CHAT_MODE_STORAGE_KEY = 'sky-agent-chat-mode-v1';

export const normalizeChatMode = value => (value === 'creator' ? 'creator' : DEFAULT_CHAT_MODE);

export const getChatMode = value => (
    CHAT_MODES.find(item => item.id === normalizeChatMode(value)) || CHAT_MODES[0]
);

export const loadChatMode = () => {
    try {
        if (typeof localStorage === 'undefined') return DEFAULT_CHAT_MODE;
        return normalizeChatMode(localStorage.getItem(CHAT_MODE_STORAGE_KEY));
    } catch (error) {
        return DEFAULT_CHAT_MODE;
    }
};

export const saveChatMode = value => {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(CHAT_MODE_STORAGE_KEY, normalizeChatMode(value));
    } catch (error) {
        /* 隐私模式/存储受限时忽略，仅本次会话生效 */
    }
};