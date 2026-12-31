# 班镜 ClassLens 商业交付测试报告与未验证项清单

- **测试版本**：`v5.0.0`（全栈独立后端 + SQLite 持久化 + 多模型流式 AI）
- **测试日期**：2026-12-31
- **测试环境**：Windows 11 x64 · Node.js `v22.22.0` · 内置 `node:sqlite` (SQLite 3 WAL) · Microsoft Edge (Headless CDP)

---

## 一、原始软件完整性诊断结论

改造前对基线文件 `班镜ClassLens-V4.9-灵动交互与温和提醒.html`（1.14 MB）及既有 GitHub 仓库进行了完整排查，确认其体积与内存占用异常偏低的真实原因如下：

1. **无独立后端服务**：原有逻辑全部通过 `__def` 与 `offlineRouter.js` 打包在单个 HTML 内，用 `window.__offlineFetch` 在浏览器中模拟接口响应；原桌面版 `ClassLens.exe` 仅用 WebView2 外壳加载内嵌的静态 `index.html`。
2. **无真实数据库与持久文件库**：数据存放在浏览器 `localStorage` 与 `IndexedDB`，更换浏览器、清空缓存或换设备后全部丢失；启动时自动注入写死的虚构模拟数据集（`__CLASSLENS_SNAPSHOT__`）。
3. **无真实账号认证与权限控制**：顶部采用下拉菜单「切换演示教师账号」加请求头 `x-user-id`，没有密码校验与服务端会话。
4. **无真实服务端加密与流式多轮 AI**：密钥暂存在浏览器内存变量并由前端直连模型接口；默认回答依赖本地关键词规则匹配，不支持真正的 SSE 流式输出、多轮上下文记忆、历史会话持久化与停止生成。
5. **夹杂大量非客户展示内容**：页面与文案中包含「单文件离线演示」「仅使用虚构数据」「模拟角色权限」「恢复模拟数据」「↻ 重播本页图表动画」等原型与调试内容。

本次重构已针对以上全部问题完成彻底的商业级全栈改造，同时按要求彻底移除了「重播本页动画」选项。

---

## 二、功能真实性深度审计发现与修复记录

在自动化验收与调用链逐项追踪过程中，实际发现了以下 6 项隐蔽缺陷并全部在交付前修复并复测通过：

| 序号 | 缺陷位置 | 问题描述 | 修复方案 | 复测状态 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `server/db/store.js` | `leaveRequests`、`classActivities`、`dutySchedules`、`teacherCollabs`、`studentGrowthNotes` 5 项业务集合键名与 `workbenchService.js` 不一致，重启后会丢失 | 对齐全部 5 项集合键名并纳入 SQLite 事务同步，并在重启测试中逐项断言恢复 | 已修复并通过 |
| 2 | `server/services/aiChatService.js` | 误监听 `req.on('close')`，Express 读取完 POST Body 即触发中止，导致未配置模型报错被吞为「已停止」 | 改用 `res.on('close')` 监听真实客户端断开，并严格按 `ABORTED` 区分中断与业务错误 | 已修复并通过 |
| 3 | `public/js/app.js` | 学生档案页「需要巩固的题型」仍使用 `localStorage`（`v4get`/`v4set`）存储 | 新增 `/api/students/:uid/practice-topics` 后端接口落库 SQLite，移除 `v4get`/`v4set` | 已修复并通过 |
| 4 | `desktop/Program.cs` | 使用了 C# 6/7 语法（`_ =`、`?.`、`catch` 内 `await`），与系统内置 .NET Framework 4.x `csc.exe` 不兼容 | 改写为标准 C# 5 语法，并新增基于随机令牌的 `/api/internal/shutdown` 优雅停机与 SQLite 刷盘 | 已修复并通过 |
| 5 | `scripts/build-release.ps1` | Windows `tar.exe` 打包中文批处理文件名存在编码乱码风险，且 PowerShell 5.1 默认给 `.bat` 写 UTF-8 BOM | 统一输出纯 ASCII、无 BOM 的根目录启动脚本 `Start-ClassLens.bat` | 已修复并通过 |
| 6 | `public/js/motion.js` / `public/styles.css` | 基线版含 `.v48-chart-replay` 按钮（`↻ 重播本页图表动画`） | 彻底移除按钮生成代码及全部关联样式，保留平滑图表展开与设置页开关 | 已修复并通过 |

---

## 三、九项强制验收测试真实结果

| 验收项 | 测试方式与执行命令 | 实测数据与观察结果 | 结论 |
| :--- | :--- | :--- | :--- |
| **1. 全新环境安装与部署测试** | ① 从 `ClassLens-v5.0.0-Server-Package.zip` 解压至全新临时目录执行 `npm ci --omit=dev` → `server/db/init.js` → `server/index.js`；② 从 `ClassLens-v5.0.0-Windows-x64-FullStack.zip` 解压至含中文路径临时目录，**清空系统 `PATH`** 仅使用包内 `runtime/node.exe` 启动；③ 直接启动编译产物 `ClassLens.exe` | 服务端包无 BOM 校验通过，启动后 `/api/health` 返回 200（RSS `99.9 MB`）；Windows 免环境包清空 `PATH` 正常运行；`ClassLens.exe` 成功拉起内置后端并在 `data/` 生成 `classlens.db` | **通过** |
| **2. 后端启动与数据库读写测试** | `npm test` (`tests/unit-stats.test.mjs` + `tests/acceptance.test.mjs`) | 未登录访问返回 401；首次初始化创建学校管理员，重复初始化拦截 409；班级、学生、双次考试、多考分析、试卷二进制上传下载、成绩修正审批、请假/班会/值日/协作/成长记录/巩固题型、DOCX/XLSX/PDF 真二进制导出全部通过；学科教师跨班/跨科/提权均被 403 拦截并写入审计日志 | **通过** |
| **3. 真实大模型接入与密钥保护测试** | `tests/acceptance.test.mjs` + 真实外部 HTTPS 探测 | SQLite `llm_providers.api_key_enc` 实测为 `v1:` 开头 AES-256-GCM 密文，前端返回零明文；通过本地 OpenAI 兼容协议服务端验证了 `/models` 拉取、连通性测试、Bearer 认证及跨块 PII 脱敏还原；**注：商业云端有效凭证因环境未提供真实 Key，详见下方未验证项** | **协议与加密通过 / 商业有效凭证待验证** |
| **4. 自由问答、多轮追问与停止生成测试** | `tests/acceptance.test.mjs` + `tests/browser-e2e.mjs`（Edge 实机交互） | SSE 逐块推送 `event: delta`；第 2 轮追问实测向模型完整携带第 1 轮问答上下文；服务端向模型发送 `学生_001`/`学生_004`，浏览器流式还原真实姓名；中途调用 `/stop` 成功中止上游流并持久化 `status=stopped` | **通过** |
| **5. 软件重启后数据恢复测试** | 完全关闭 Express 与 SQLite，清空全部进程内存缓存与密钥缓存后冷重启 | 原登录会话 Token 仍有效；2 场考试成绩、上传 PDF 试卷、全部 6 类班务/学生记录、多轮 AI 对话记录与加密大模型密钥 100% 恢复可用 | **通过** |
| **6. 网络中断、密钥错误与接口异常测试** | 协议异常用例 + 实测 `https://api.deepseek.com/v1` 无效密钥 | 未配置模型返回 `LLM_NOT_CONFIGURED`；401 返回 `INVALID_API_KEY`；404 返回 `MODEL_NOT_FOUND`；429 返回 `RATE_LIMITED`；端口不可达返回 `NETWORK_REFUSED`；真实公网 DeepSeek 无效 Key 探测耗时 `178 ms`，返回明确鉴权失败提示与真实 `request_id`，无任何伪造成功 | **通过** |
| **7. 全部按钮、菜单与核心业务功能测试** | `node tests/browser-e2e.mjs`（真实无头 Microsoft Edge，1440×900） | 实测完成首次初始化向导、登出重登、逐一点击全部 **15 个侧边栏页面**、班级分析分数段点击下钻、AI 助手多轮流式问答与刷新恢复；控制台错误 `0`、页面未捕获异常 `0` | **通过** |
| **8. 客户可见界面非正式文案排查** | 源码正则扫描（28 个文件）+ 真实浏览器 15 页渲染 `document.body.innerText` 逐页扫描 | 非正式文案命中 `0` 处；`.v48-chart-replay` 节点与「重播本页」字样均为 `0` | **通过** |
| **9. 实际内存占用、稳定性与性能检查** | 60 次并发混合请求（健康检查、工作台初始化、班级分析、学生列表、会话列表） | 60/60 请求全部 HTTP 200；响应延迟 **P50 = 18.3 ms**、**P95 = 22.0 ms**；空闲 RSS 约 `99.9 MB`，高并发压测后 RSS `149.8 MB`、V8 Heap `50.7 MB`，无内存泄漏或异常崩溃 | **通过** |

---

## 四、未验证项目与已知限制（如实披露）

遵循「不虚构测试结果、不隐瞒未测条件」的原则，以下事项需在客户真实生产环境完成最终确认：

1. **商业云端大模型有效凭证端到端推理（未验证）**：当前交付验收环境未提供有效的商业大模型 API Key（如 DeepSeek、通义千问、OpenAI、Gemini 等），且本机未运行 Ollama。代码层已通过真实 HTTP SSE 协议测试与真实公网 DeepSeek 401 鉴权链路测试，客户在「系统设置 → 大模型配置」填入真实有效 Key 后，请点击 **测试连接** 并在 **AI 助手** 发送一条提问完成最终确认。
2. **Docker 容器实机构建与运行（未验证）**：已提供标准 `Dockerfile`、`docker-compose.yml` 与健康检查配置，但当前验收主机未安装 Docker Engine，需在目标 Linux/Docker 服务器执行 `docker compose up -d --build` 实际验证。
3. **Windows 代码签名（已知限制）**：交付包内的 `ClassLens.exe` 尚未附加商业 EV/OV 代码签名证书，在开启 Windows SmartScreen 的新电脑上首次双击可能弹出「未知发布者」提示，点击「更多信息 → 仍要运行」即可，正式大面积校内分发建议由采购方或发行方加签证书。
4. **纯视觉偏好本地存储说明（非缺陷）**：主题配色、自定义壁纸、侧栏收起状态及动效开关保留在当前浏览器 `localStorage` 中，仅作界面外观偏好，不包含任何业务数据或账号凭据。
