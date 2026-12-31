<p align="center">
  <img src="assets/banner.svg" width="100%" alt="班镜 ClassLens · 中小学教师与班主任全栈智能工作台">
</p>

<h1 align="center">班镜 ClassLens</h1>

<p align="center">
  <strong>把排课考勤、成绩诊断、学生成长档案、家校沟通与多模型 AI 助手，收进一套私有化部署的教师工作台。</strong>
</p>

<p align="center">
  <img alt="Version 5.0.0" src="https://img.shields.io/badge/version-5.0.0-1e62c8?style=flat-square">
  <img alt="Node.js 22+" src="https://img.shields.io/badge/Node.js-22.5%2B-2c9a7d?style=flat-square">
  <img alt="SQLite WAL" src="https://img.shields.io/badge/Database-SQLite%203%20WAL-3672b8?style=flat-square">
  <img alt="Windows / Linux / Docker" src="https://img.shields.io/badge/Deploy-Windows%20%7C%20Linux%20%7C%20Docker-4b6b88?style=flat-square">
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="README_EN.md">English</a>
</p>

<p align="center">
  <a href="#你能用班镜做什么">核心场景</a> ·
  <a href="#功能亮点与实机界面">功能与界面</a> ·
  <a href="#系统架构与数据安全">架构与安全</a> ·
  <a href="#支持的-ai-大模型">模型支持</a> ·
  <a href="#快速开始">快速部署</a> ·
  <a href="#交付文档与验收记录">交付文档</a>
</p>

<p align="center">
  <img src="assets/dashboard.png" width="100%" alt="班镜 ClassLens 总工作台实机界面">
</p>

---

## 为什么做班镜

一张 Excel 成绩表只能告诉你这次考了多少分。真正花掉一线老师半个晚上的，是后面的那些事：谁连续两次在滑坡、哪几道大题全班错得最多、缺考的同学有没有把平均分拉偏、期中后找家长聊该怎么开口才不制造焦虑，以及明天上午的课表、点名和待办有没有漏项。

很多老师手里同时开着三四个表格、十几个微信群和一堆零散的 Word 文档。班镜做的事很直接：把这些日常动作收拢到一套可以部署在自己电脑或学校机房的独立软件里。不需要把学生名单上传给陌生 SaaS 平台，也不需要懂编程，安装好就能建班、录分、看图、写沟通草稿、接上自己常用的大模型连续追问学情。

---

## 你能用班镜做什么

- **一屏管日常**：集中处理今日课表、截止待办、早自习/全日点名（未点名明确记为「未记录」，不自动假定全勤）、请假联动、班会、值日和教师协作。
- **严谨算成绩**：导入 `.xlsx` / `.xls` / `.csv` 或用向导分步建档，把缺考、免考、未交卷和 0 分彻底分开，支持不同满分的跨考试综合得分率对比。
- **点击下钻看名单**：从班级分数段柱状图直接点开对应区间学生名单，一键跳进个人成长档案，查看历次趋势、学科雷达、阶段目标与巩固题型。
- **真流式多轮 AI 助手**：对接 DeepSeek、通义千问、Kimi、智谱 GLM、OpenAI、Claude、Gemini 或校内本地 Ollama；支持自由问答、多轮连续追问、历史会话保存、实时流式输出与随时停止生成。
- **带脱敏与审核的家校沟通**：调用模型前在后端自动把学生真实姓名和学号替换为代号，生成后自动检查是否误露他人姓名、班级排名或焦虑措辞；所有草稿须教师确认后手动复制发送。
- **多角色独立隔离**：学校管理员、年级组长、班主任、学科教师各按账号密码登录，任课老师看不到非任教班级和学科的数据，每次敏感操作记入审计日志。
- **一键出正式文档**：直接导出标准 `.docx`、`.xlsx`、`.pdf`、`.csv` 和可打印图文报告，导出前自动过一遍隐私检查。

---

## 功能亮点与实机界面

### 1. 班级成绩分析与多考对比

支持**单次考试深度分析**和**任意非连续多次考试综合分析**。不同试卷哪怕满分不同（例如 120 分与 100 分混排），系统都会按各场实际满分归一化为得分率后再比较，不简单把原始分相加。点击分数段柱条立即展开该分数段学生名单，悬停任意箱线图、折线图或雷达图可查看详细统计口径。

<p align="center">
  <img src="assets/analysis.png" width="100%" alt="班镜 ClassLens 班级成绩分析与下钻名单">
</p>

### 2. 真流式多轮 AI 教学助手

这不是套着关键词规则的假聊天框。后端通过原生 SSE 流实时转发所选大模型的输出，支持**自由提问、多轮上下文记忆、新建与切换历史会话、重命名/删除会话、以及中途点击「停止生成」立即断开上游请求**。勾选顶部「结合当前班级/考试数据」后，服务端会自动提取当前登录教师授权范围内的学情统计并完成姓名脱敏，让模型基于真实数字回答问题；模型报错或未配置时直接显示清晰原因，绝不伪造回复。

<p align="center">
  <img src="assets/assistant.png" width="100%" alt="班镜 ClassLens 流式多轮 AI 教学助手">
</p>

### 3. 学生成长档案与教学干预闭环

每个学生拥有独立的历次考试趋势图、个人与班均对比雷达图、阶段目标达标追踪、客观成长记录时间轴、服务端保存的试卷附件以及需要巩固的题型清单。遇到薄弱题型，可以直接交由已配置的大模型生成 3 道由易到难的变式巩固题，或在教学干预页追踪一次辅导前后学生的真实得分率变化。

<p align="center">
  <img src="assets/students.png" width="100%" alt="班镜 ClassLens 学生个人成长档案">
</p>

### 4. 服务端加密的多模型管理与外观定制

在「系统设置」里可以保存多套模型方案（比如日常教研用 DeepSeek，校内离线用本地 Ollama），一键测试接口连通性并拉取可用模型列表。所有 API Key 在写入 SQLite 前都会经过服务端 `AES-256-GCM` 加密，页面仅展示脱敏掩码（如 `sk-li••••1234`），彻底杜绝浏览器明文泄露。界面同时提供多套亮暗主题、玻璃通透度调节与自定义壁纸。

<p align="center">
  <img src="assets/models.png" width="100%" alt="班镜 ClassLens 服务端加密大模型配置与系统设置">
</p>

### 5. 首次启用向导与 RBAC 账号权限矩阵

全新部署首次打开时，系统呈现简洁的学校管理员初始化页面，一分钟完成建校、建班与管理员密码设置；之后管理员可在「权限管理」直接为校内老师开通账号、划分班级和学科授权范围、重置密码并查阅完整安全审计日志。

<table>
  <tr>
    <td width="50%"><img src="assets/login-setup.png" width="100%" alt="首次启用初始化页面"></td>
    <td width="50%"><img src="assets/rbac.png" width="100%" alt="账号创建、RBAC 权限矩阵与审计日志"></td>
  </tr>
  <tr>
    <td align="center"><sub>首次启用 · 独立账号初始化门户</sub></td>
    <td align="center"><sub>权限管理 · 账号开通、角色隔离与审计日志</sub></td>
  </tr>
</table>

---

## 系统架构与数据安全

班镜采用前后端分离的单体私有化架构，无需额外部署外部数据库中间件，开箱即具备完整的关系型持久化与安全边界：

```mermaid
flowchart LR
  subgraph Client["客户端（浏览器 / Windows 桌面端 WebView2）"]
    UI["模块化前端工作台\n15 个教务与分析视图 · SSE 流式渲染"]
  end

  subgraph Server["独立后端服务（Node.js 22 + Express）"]
    Auth["认证与 RBAC 中间件\nscrypt 密码哈希 · HttpOnly 会话 · 角色范围校验"]
    Biz["核心业务引擎\n统计核算 · 成绩审批 · 教学班务 · Word/Excel/PDF 导出"]
    AIProxy["AI 代理与隐私网关\nAES-256-GCM 密钥解密 · 流式 PII 脱敏还原 · AbortController"]
  end

  subgraph Storage["本地私有持久化层（data/）"]
    DB[("SQLite 3 (WAL)\nPII 与业务表分离 · 会话与审计日志")]
    Files["服务端文件库\n试卷原件 · 成绩修正证明 · 脱敏运行日志"]
  end

  LLM["外部 / 本地大模型 API\nDeepSeek · Qwen · OpenAI · Claude · Gemini · Ollama"]

  UI <-->|"HTTP / SSE (同源 Cookie)"| Auth
  Auth --> Biz
  Auth --> AIProxy
  Biz <--> DB
  Biz <--> Files
  AIProxy <--> DB
  AIProxy <-->|"脱敏后 HTTPS / LAN 请求"| LLM
```

- **真实数据库持久化**：基于 Node.js 22 原生 SQLite 3（WAL 模式，开启外键约束），覆盖账号、会话、学生 PII、考试成绩、小题知识点、试卷元数据、成绩修正、加密模型配置、AI 多轮会话与安全审计日志；重启服务或电脑后数据完整恢复。
- **PII 隔离与流式脱敏**：学生真实姓名与学号存放在独立 `student_pii` 表；外发大模型前自动替换为 `学生_001` 等代号，流式返回时采用跨块缓冲还原算法实时恢复真实姓名，兼顾隐私与流畅阅读。
- **成绩修正可追溯**：已入库成绩不可随意覆盖，修改单个分数须填写原因并上传证明材料，经学校管理员审批通过后生效并记入审计日志；批量导入支持一键撤销和历史快照回滚。

---

## 支持的 AI 大模型

| 服务商 / 运行方式 | 协议类型 | Base URL 示例 | 常见模型 | 联网要求 |
| :--- | :--- | :--- | :--- | :--- |
| DeepSeek | OpenAI 兼容 | `https://api.deepseek.com/v1` | `deepseek-chat`、`deepseek-reasoner` | 需访问外网 |
| 阿里云百炼（通义千问） | OpenAI 兼容 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus`、`qwen-max` | 需访问外网 |
| 月之暗面（Kimi） | OpenAI 兼容 | `https://api.moonshot.cn/v1` | `moonshot-v1-32k` | 需访问外网 |
| 智谱清言（GLM） | OpenAI 兼容 | `https://open.bigmodel.cn/api/paas/v4` | `glm-4-plus`、`glm-4-flash` | 需访问外网 |
| OpenAI / SiliconFlow / OpenRouter | OpenAI 兼容 | `https://api.openai.com/v1` | `gpt-4o-mini`、`gpt-4o` | 需访问外网 |
| Anthropic | Anthropic API | `https://api.anthropic.com` | `claude-sonnet-4-20250514` | 需访问外网 |
| Google Gemini | Gemini API | `https://generativelanguage.googleapis.com` | `gemini-2.5-flash`、`gemini-2.5-pro` | 需访问外网 |
| Ollama / vLLM | 本地模型服务 | `http://127.0.0.1:11434/v1` | `qwen2.5:7b`、`deepseek-r1:8b` | 校园内网即可 |

详细配置步骤与费用估算见 [模型接入与配置说明](docs/MODEL_CONFIG.md)。

---

## 快速开始

### 方式一：Windows 全栈桌面包（零开发环境，推荐个人教师使用）

下载并解压发行包 `ClassLens-v5.0.0-Windows-x64-FullStack.zip` 后，直接双击目录中的 **`ClassLens.exe`** 即可。

- 内置完整 Node.js 22 运行时、后端服务、SQLite 数据库与全部依赖，**电脑上不需要预先安装 Node.js 或任何开发工具**。
- 启动后程序自动在本地拉起后端服务并打开桌面工作台，关闭窗口时自动刷盘并停止后台进程。

### 方式二：从源码或服务端包启动（适合学校局域网多人访问）

需要本机已安装 Node.js `>= 22.5.0`：

```bash
git clone https://github.com/whukkk/ClassLens.git
cd ClassLens
npm install
npm run db:init
npm start
```

Windows 用户也可在解压 `ClassLens-v5.0.0-Server-Package.zip` 后直接双击 **`Start-ClassLens.bat`**，Linux / macOS 用户运行 `./scripts/start-linux-mac.sh`。浏览器访问 `http://127.0.0.1:3210` 即可进入首次初始化向导。

### 方式三：Docker Compose 一键部署

```bash
cp .env.example .env
docker compose up -d --build
```

检查服务就绪状态：

```bash
curl http://127.0.0.1:3210/api/health
```

---

## 打包与自动化验收

仓库自带一键打包脚本与完整自动化验收套件：

```bash
# 运行统计单元测试 + 全栈端到端验收测试（认证、RBAC、加密、SSE 流式、重启恢复、异常与压测）
npm test

# 构建服务端交付包与 Windows x64 全栈桌面交付包（产物输出至 dist/）
powershell -ExecutionPolicy Bypass -File scripts/build-release.ps1

# 使用本机 Edge 执行 15 个页面的零开发环境真实浏览器验收
node tests/browser-e2e.mjs
```

---

## 交付文档与验收记录

| 文档 | 内容说明 |
| :--- | :--- |
| [客户使用手册](docs/USER_MANUAL.md) | 首次初始化、日常排课考勤、成绩导入、学情分析、AI 助手与备份操作指引 |
| [模型接入与配置说明](docs/MODEL_CONFIG.md) | 主流云端模型与本地 Ollama 配置方法、密钥加密机制、联网要求与成本估算 |
| [部署与维护说明](docs/DEPLOYMENT.md) | Windows 桌面包、局域网服务端、Docker 部署、数据目录结构、备份迁移与运维排障 |
| [测试报告与未验证清单](docs/TEST_REPORT.md) | 九项强制验收实测结果、并发性能与内存数据、缺陷修复记录及如实披露的未验证项 |

---

## 项目目录结构

```text
ClassLens/
├── server/                 # 独立后端服务（Express + SQLite WAL + AES-256-GCM + 流式 AI 网关）
│   ├── db/                 # schema.sql、database.js、init.js、store.js
│   ├── middleware/         # 会话鉴权、安全响应头、脱敏请求日志
│   ├── services/           # 统计引擎、多模型流式服务、AI 会话、RBAC、教务、导出与导入解析
│   └── utils/              # AES-256-GCM / scrypt 加密工具、按日滚动脱敏日志
├── public/                 # 模块化前端工程（HTML / CSS / ES Modules，无构建黑盒）
├── desktop/                # Windows 全栈桌面启动器（C# WebView2，托管本地真实后端进程）
├── scripts/                # Windows/Linux 一键启动脚本与正式发版打包脚本
├── tests/                  # 单元测试、全栈端到端验收套件与真实无头浏览器 15 页验收脚本
├── docs/                   # 客户手册、模型配置、部署运维与真实测试报告
├── Dockerfile              # 容器镜像定义
└── docker-compose.yml      # 容器编排配置
```

---

## 许可与致谢

本项目桌面端启动器使用 Microsoft Edge WebView2 SDK，相关第三方许可文件保留于 `desktop/licenses/` 目录。欢迎一线教师与开发者提交 Issue 或 Pull Request，一起把日常教务工具做得更顺手、更克制。
