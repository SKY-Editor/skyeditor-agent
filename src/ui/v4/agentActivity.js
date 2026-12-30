/**
 * SKY Agent v4 UI — Agent 工作阶段文案（R17）
 * 统一给消息流底部的工作指示器与输入框工作状态使用，
 * 保证「模型思考 / 生成回复 / 执行工具 / 整理结果」阶段切换时文案一致、持续可见。
 */

export const TOOL_LABELS = {
    'project.getOverview': '读取项目概览',
    'project.listTargets': '列出角色与舞台',
    'project.getTarget': '读取角色详情',
    'project.getVariables': '读取变量与列表',
    'project.getStage': '读取舞台状态',
    'project.getExtensions': '读取已加载扩展',
    'project.create': '新建项目',
    'project.open': '打开项目',
    'project.revealFile': '在文件管理器中定位项目',
    'editor.listActions': '查询编辑器功能与设置',
    'editor.invoke': '执行编辑器功能',
    'editor.openSettings': '打开设置并定位',
    'runtime.getFps': '读取运行帧率',
    'file.getWorkspace': '读取工作区信息',
    'file.listTree': '浏览工作区目录',
    'file.stat': '查看文件信息',
    'file.read': '读取文件',
    'file.search': '搜索工作区',
    'file.reveal': '定位工作区文件',
    'source.listTargets': '列出可编辑目标',
    'source.readTarget': '读取积木源码',
    'source.writeTarget': '写回积木源码',
    'source.undo': '撤销源码修改',
    'ui.render': '渲染交互卡片',
    'ui.ask': '向你发起询问',
    'utility.getTime': '查询当前时间',
    'utility.getRegion': '查询地区信息',
    'utility.getWeather': '查询实时天气',
    'utility.counter': '操作计数器',
    'utility.convertUnit': '换算计量单位',
    'utility.convertCurrency': '换算货币汇率',
    'utility.calculate': '计算算术表达式'
};

export function toolLabel(name) {
    const key = String(name || '').replace('__', '.');
    return TOOL_LABELS[key] || key || '工具';
}

/** 把 run.activity 翻译成界面可读的阶段说明 */
export function describeActivity(activity, fallbackStep = 1) {
    const info = activity && typeof activity === 'object' ? activity : {};
    const phase = info.phase || 'thinking';
    const step = Number(info.step) || Number(fallbackStep) || 1;
    if (phase === 'tool') {
        const rawName = String(info.toolCapability || info.toolName || '').replace('__', '.');
        if (rawName === 'ui.ask') {
            return { phase, step, title: '等待你的回答…' };
        }
        const name = toolLabel(info.toolCapability || info.toolName);
        return { phase, step, title: `正在执行：${name}` };
    }
    if (phase === 'after-tool') {
        return {
            phase,
            step,
            title: info.toolOk === false ? '工具执行失败，正在整理原因…' : '正在整理工具结果…'
        };
    }
    if (phase === 'reasoning') {
        return { phase, step, title: '正在深度思考…' };
    }
    if (phase === 'generating') {
        return { phase, step, title: '正在生成回复…' };
    }
    return { phase: 'thinking', step, title: step > 1 ? '正在思考下一步…' : '正在思考…' };
}

/**
 * 深度思考耗时格式化：
 *   < 1 分钟：12秒
 *   < 1 小时：1分5秒（只显示到分钟级）
 *   >= 1 小时：1时2分5秒
 * 高位为 0 的单位不显示。
 */
export function formatElapsed(ms) {
    const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) return `${hours}时${minutes}分${seconds}秒`;
    if (minutes > 0) return `${minutes}分${seconds}秒`;
    return `${seconds}秒`;
}