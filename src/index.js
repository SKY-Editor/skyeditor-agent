/**
 * skyeditor-agent 入口
 * 提供 mount/unmount 两个方法，供 scratch-gui 侧临时挂载壳调用。
 * mount 将 SKY Agent React 树挂到指定容器，独立于 scratch-gui 的 React 树。
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import AIWindow from './ui/AIWindow.jsx';
import EditorBridge from './bridge/EditorBridge.js';

export { EditorBridge };

/**
 * 挂载 SKY Agent
 * @param {HTMLElement} container 挂载容器
 * @param {object} bridge EditorBridge 实例（封装 vm）
 * @param {object} options { windowEngine, chrome, onClose }
 *   windowEngine：scratch-gui 侧提供的 DOM 窗口外壳引擎（旧通道，保留兼容）；
 *   chrome：是否渲染 agent 自带的标题栏，宿主已提供窗口壳时传 false。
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
        {className: 'sea-crash'},
        React.createElement('div', {className: 'sea-crash-title'}, 'SKY Agent 加载失败'),
        React.createElement(
          'div',
          {className: 'sea-crash-msg'},
          String((error && error.message) || error || '未知错误')
        ),
        React.createElement('div', {className: 'sea-crash-hint'}, '本地缓存数据可能已损坏，可清理后重载恢复。'),
        React.createElement(
          'button',
          {type: 'button', className: 'sea-crash-btn', onClick: this.handleReset},
          '清理本地数据并重载'
        )
      );
    }
    return this.props.children;
  }
}

export function mount(container, bridge, options = {}) {
  if (!container) throw new Error('mount: 缺少 container');
  if (!bridge) throw new Error('mount: 缺少 EditorBridge 实例');
  const root = createRoot(container);
  root.render(
    React.createElement(
      AgentErrorBoundary,
      null,
      React.createElement(AIWindow, {
        bridge,
        windowEngine: options.windowEngine || null,
        // chrome:false —— 宿主（scratch-gui 的 Win11Window 壳）已提供标题栏与三按钮，
        // agent 只输出内容区，避免两套窗口外观重复渲染。
        chrome: options.chrome !== false,
        onClose: options.onClose || null,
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

export default { mount, unmount };
