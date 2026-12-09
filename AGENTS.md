# 开发、安装与交互规范

## 一、源码与构建约束
- 修改 `src/renderer/` 后必跑 `npm run build:renderer`，生成的 `meter-renderer.js` 随变更一并提交；改后运行 `npm test`（测试使用临时目录）。
- 本地日志、安装清单、备份与抓包严禁入库；运行依赖 Node.js 内置模块与自带 ASAR 引擎，无需 `npm install`。
- UI 汉化改 `src/renderer/template.html` 与渲染 JS，保持 DOM ID、选择器、事件绑定与数据结构完整；构建并测试后再安装。

## 二、安装与热注入（仅用户要求时执行）
- 需 Node.js ≥ 22.4（Python 可选）：`node cli.js check | install | status | live | restore`（自定义路径传 `--path "<path-to-app.asar>"`）。
- 分别核查 `status` 中的 `asarPatched` 与 `liveWindow.active`（磁盘补丁不代表当前运行窗口已加载）。
- CDP 热注入时保持 Antigravity 运行，**严禁在会话内终止宿主进程**；若 ASAR 锁文件，报错请用户关闭客户端后重试。

## 三、发布版本 99 进位规则
- 正式版从 `1.0.0`（tag `v1.0.0`）起第三位整数递增，满 `99` 进第二位：`1.0.99 -> 1.1.0`（见 `meter-core.js` `getNextReleaseVersion`；`parseSemver`/`compareVersions` 兼容历史 `0.x` 与预发布标签）。

## 四、AI 交互硬红线
- **严禁未经要求改码/构建/安装**：用户只在 IDE 改码，除非明确要求，禁编辑文件、重构或跑构建安装命令。
- **快查白话简答**：涉及功能或代码逻辑时快速核查相关源码后用简短白话直答，避免深搜与冗长跑测。
- **纯对话零工具**：不涉及代码或内部实现的问题直接回答，不读文件不跑命令。
