# skyeditor-agent

SKY Editor 专属 AI 助手（测试阶段仓库）。

## 定位

- 独立仓库开发 AI 编程助手能力，测试阶段临时挂载到 scratch-gui 的 SKYEditor 主题侧边栏（"AI" 标签弹窗）。
- 与 gandi-plugins/ai-assistant 的核心区别：**不采用 UCF 文本翻译方案**，AI 通过封装 API **直接读取/修改 Scratch 积木原生结构（block JSON）**，实现任意项目、任意新扩展积木均可理解操作（项目可复制性）。
- 窗口 UI 与主流 PC 端 AI 软件一致（左侧会话列表 + 中间消息流 + 底部输入框），窗口样式复用 SKYEditor 主题（createSkyWin11Window 引擎）。
- 网页版先行；API 服务商/密钥由用户自填，不内置任何密钥。

## 铁律（最高约束）

**不允许面向结果编程。**

- 所有功能必须真实实现，严禁为通过构建/测试写空壳、占位、写死、硬编码结果。
- 交付验收以真实运行现象为最终判定标准（浏览器实跑看到效果），不以 `npm run build` 通过、语法检查通过为完成依据。
- 无法实现或存在未联调项时必须如实披露，禁止隐瞒。

## 目录结构

```
src/
├── ui/         Agent 逻辑模块（attachments / historySummary / stageRouter / storage / textSafe）
│   └── v4/     Agent 窗口 UI（AgentApp 根壳 / Sidebar / Composer / Messages / RightPanel / SettingsDialog / Screens / 概览 / 模型接入 / v3 对话 / UiCard / theme.css / primitives）
├── v3/         Agent v3 内核（Host / Kernel / 上下文 / Token 计量 / 模型注册表 / Runtime / 通道 / 会话持久化）
├── llm/        LLM 接入层（多服务商适配 / SSE 流式 / 思维链提取）
├── bridge/     编辑器桥接层（封装 vm / Blockly / Redux / 快照仓库）
├── tools/      AI 工具集（读积木 / 写积木 / 造型 / 舞台 / 扩展 / 快照 / 记忆）
├── prompts/    提示词系统（操作手册 + 动态项目状态 + 动态积木定义）
└── memory/     记忆存储（规划中，当前为空）
scripts/        构建与同步脚本（sync-build.mjs）
tests/          Node 内置测试（stageRouter / toolResult / historySummary / bridge；v3/ 内核契约与链路）
docs/           开发文档（规划中，当前为空）
```

> 说明：`scratch-gui-bridge/` 为历史目录（当前为空）；实际挂载壳在
> `scratch-gui/src/components/gui/sky-ai-window.jsx`。

## 本地验证

```bash
npm run build        # 仅构建 dist
npm run build:sync   # 构建 + 同步到 scratch-gui/static（推荐）
npm test             # 最小回归（Node 内置 test，无需额外依赖）
```

## 里程碑

当前按《SKYEditor-Agent-完善规划》v2.0 推进：

- **M0（进行中）**：正确性基线——快照/回滚、项目摘要、工具结果分级、截图多模态、会话操作摘要、构建同步、最小回归测试
- **M1**：编辑能力补齐 + 输出/提示词 v2（计划卡、验证卡、Core Prompt）
- **M2**：智能与成本（上下文预算、提示词分层、错误重试、记忆、UI 卡片）
- **M3**：工程与体验（文件拆分、调试面板、会话搜索/导出、插件注册）

规划文档（本地）：`E:\豆包下载\SKYEditor-Agent-完善规划.md`。M0 完成后归档到 `docs/`。
