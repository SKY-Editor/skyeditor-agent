/**
 * skyeditor-agent 入口
 * 提供 mount/unmount 两个方法，供 scratch-gui 侧临时挂载壳调用。
 * mount 将 SKY Agent React 树挂到指定容器，独立于 scratch-gui 的 React 树。
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import AgentApp from './ui/v4/AgentApp.jsx';
import EditorBridge from './bridge/EditorBridge.js';
import { t, setLocale, detectLocale } from './i18n/index.js';

export { EditorBridge };

/**
 * 挂载 SKY Agent
 * @param {HTMLElement} container 挂载容器
 * @param {object} bridge EditorBridge 实例（封装 vm）
 * @param {object} options { windowEngine, chrome, onClose, locale }
 *   windowEngine：scratch-gui 侧提供的 DOM 窗口外壳引擎（旧通道，保留兼容）；
 *   chrome：是否渲染 agent 自带的标题栏，宿主已提供窗口壳时传 false；
 *   locale：编辑器当前语言（如 zh-cn / en / zh-tw / ja / ko / ru）。
 * @returns {object} { root, unmount }
 */
/**
 * 渲染兜底（错误边界）：storage.js 已对 localStorage 做防御性解析与迁移，
 * 这里再兜一层——即使 React 树渲染期仍抛错，也只降级为窗口内错误提示，
 * 绝不把异常冒泡到 scratch-gui 的 React 树导致整页白屏。
 */
class AgentErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {error: null};
    this.handleReset = this.handleReset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return {error};
  }

  componentDidCatch(error, info) {
    // 保留真实堆栈，便于用户反馈与本地排查
    console.error('[skyeditor-agent] 渲染异常已兜底，页面未白屏:', error, info);
  }

  handleReset() {
    try {
      localStorage.removeItem('skyeditor-agent-sessions-v1');
      localStorage.removeItem('skyeditor-agent-config-v1');
      localStorage.removeItem('skyeditor-agent-input-flags-v1');
      localStorage.removeItem('skyeditor-agent-typo-v1');
      localStorage.removeItem('skyeditor-agent-schema-version');
    } catch (e) {
      // 忽略：隐私模式禁写时仅重载
    }
    location.reload();
  }

  render() {
    const {error} = this.state;
    if (error) {
      return React.createElement(
        'div',
        {className: 'sag-crash'},
        React.createElement('div', {className: 'sag-crash-title'}, t('error.title')),
        React.createElement(
          'div',
          {className: 'sag-crash-msg'},
          String((error && error.message) || error || t('error.unknown'))
        ),
        React.createElement('div', {className: 'sag-crash-hint'}, t('error.hint')),
        React.createElement(
          'button',
          {type: 'button', className: 'sag-crash-btn', onClick: this.handleReset},
          t('error.reset')
        )
      );
    }
    return this.props.children;
  }
}

export function mount(container, bridge, options = {}) {
  if (!container) throw new Error('mount: 缺少 container');
  if (!bridge) throw new Error('mount: 缺少 EditorBridge 实例');
  // 语言：宿主传入优先（跟随编辑器语言选项），否则读 <html lang> / 浏览器语言，最终回退简体中文
  setLocale(options.locale || detectLocale());
  const root = createRoot(container);
  root.render(
    React.createElement(
      AgentErrorBoundary,
      null,
      React.createElement(AgentApp, {
        bridge,
        windowEngine: options.windowEngine || null,
        // chrome:false —— 宿主（scratch-gui 的 Win11Window 壳）已提供标题栏与三按钮，
        // agent 只输出内容区，避免两套窗口外观重复渲染。
        chrome: options.chrome !== false,
        onClose: options.onClose || null,
        projectTitle: options.projectTitle || '',
        // 宿主注入的创客次元账号桥（资料 / 登录窗口 / 授权后的凭证读取）
        accountBridge: options.accountBridge || null
      })
    )
  );
  return {
    root,
    unmount() {
      root.unmount();
    }
  };
}

export function unmount(instance) {
  if (instance && typeof instance.unmount === 'function') instance.unmount();
}

// Agent v3（R0/R1）：供挂载壳创建真实 Host / Kernel，并把上下文 / 模型 / Runtime 暴露给宿主。
// 旧版 mount/EditorBridge 保持不变，v3 只增加命名导出，不改变现有渲染路径。
export {
  createKernel,
  createEditorHost,
  createAgentStack,
  createContextManager,
  createModelRegistry,
  createTokenMeter,
  createChatClient,
  saveModelConfig,
  loadModelConfig,
  clearModelConfig,
  MODEL_CONFIG_KEY,
  createAgentChannel,
  createDefaultTransport,
  createSessionStore,
  createIndexedDbBackend,
  createLocalStorageBackend,
  createMemoryBackend,
  migrateLegacySessions,
  cleanupLegacySessions,
  createSessionPersistence,
  sessionToChatView
} from './v3/index.js';

export default { mount, unmount };
