# ClassLens 后端功能真实性覆盖矩阵（5.2.1 基线→5.3）

**验收方法：**仅虚构独立账号/学生/成绩/附件，新启动真实 `server/server.cjs` 与本地 SQLite；浏览器连接实际生成页面。源代码路径只是调用链索引，不视为测试通过。5.3 最终实测结果见本文末尾与同目录原始日志；无外部模型授权，不测试真实供应商/收费/实际语义质量。

| 客户页面/动作 | 实际前端→HTTP | 持久化与权限链 | 独立验收 / 已识别限制 |
|---|---|---|---|
| 首次启动、注册、登录、注销、账号状态 | business-ui.js → auth/setup,register,registration-options,login,logout,status,password | auth.cjs；凭证哈希、账号状态/范围/会话；Windows 初始令牌 | native-setup-auth, rbac-auth-hierarchy, rbac-qa, rbac-login-ui；5.3 年级后再班级，独立浏览器通过 |
| 账号管理、年级班级、学科 | auth/users, auth/grades, classes, settings, auth/audit | 分层角色和校方作用域，状态/审计；班科明确授权 | rbac-qa、rbac-auth-hierarchy、security-final；审查单班/单科/伪造级别、停用即时失效 |
| 总工作台：课程、教学准备、待办、最近成绩、班务摘要 | GET workbench/summary + bootstrap | 聚合真实 SQLite 业务记录；当前班/科过滤 | audit-e2e、qa-http、glass-visual-qa，空数据不伪造 |
| 全局搜索 | GET search?q= | 搜索名册、考试、预警、待办、资源、课表；权限过滤 | backend-completeness：基线名册无考试不可搜，5.3 实际HTTP修复通过 |
| 日程/待办、新建/延期/完成/删除 | schedules GET/POST/PUT/DELETE；todos GET/POST/PUT/DELETE | business.cjs→legacy→analytics SQLite；班科限制 | business-audit-http、audit-e2e；新增日期/倒序时间输入错误、重启验证 |
| 顶部提醒、标已读、静音开关 | notifications GET/PUT read，todos；原 localStorage 提醒偏好 | SQLite read_by 按用户；旧本机静音和主题偏好；5.3目标账号偏好 | business-audit-http 通知防越权；5.3 HTTP与同浏览器账号隔离/重启实测通过 |
| 教学计划与课时、反思、修改和删除 | teaching/plans GET/POST/PUT/DELETE；schedules | business guard→真实记录，课时上限、删计划清引用 | business-audit-http，qa-http；重启 |
| 备课草稿、十段正文、修订和审核 | teaching/preps/draft POST；preps GET/PUT；AI chats/stream | 真实模型协议产生文本→教师确认→存草稿，不调用禁用旧预设 | AI协议/真实浏览器保存；真实供应商未验；基线草稿正文先塞 objectives，十段需逐段确认 |
| 分层作业、完成登记、试卷出题审卷 | teaching/assignments GET/POST/PUT；assessments GET/POST/PUT | 入库题目和审核，编辑撤销旧审定，分层记录 | business-audit-http；题目真实外部来源、答案正确性依赖人工审核 |
| 教师知识库、共享、搜索、复用、删除/编辑 | resources GET/POST/DELETE, /reuse；5.3编辑新增 | 个人所有人+班科作用域；复用防对象穿越 | backend-completeness：基线创建后教师自己不可见，同班共享不可见，5.3 HTTP真实回读与重启通过 |
| 考勤/请假证明/班会活动/值日/协作/班级周报 | attendance GET/POST；leaves,activities,duties,collabs GET/POST/PUT；collabs/recipients；class-weekly-report | SQLite；学科教师班级行政事务禁访，协作收件人和通知真实 | business-audit-http、audit-e2e；请假连续日期与考勤联动、审批历史 |
| 成绩导入与模板、纸卷/附件上传、学科添加 | import/template/preview/commit；v45/intake/context/save；files、v45/papers；settings | 输入验证、学生名册、文件真实字节/sha/scope，禁止教师覆盖正式成绩 | qa-http、business-audit-http、audit-e2e；模板基线字面BOM/CRLF；仅CSV明确支持，5.2.1 原生XLSX输入未支持；5.3 实际 OOXML 浏览器解析、选择工作表、HTTP预览确认、零分及日期正确、公式拒绝、重启读取通过；客户端解析是合法功能 |
| 成绩录入/考试管理/更正申请、证明、审批、拒绝/成绩记录 | scores PUT；exams PUT/DELETE；v4/corrections GET/POST/PUT，v4/score-history | 正式分数 SQLite、revision 防旧申请覆盖、只所属班管审批，校方/组长直改留痕 | rbac-qa、rbac-business、rbac-grade-ui、audit-e2e，78→83拒绝仍78、批准后83 |
| 班级分析、趋势、综合多场、得分率点击分段名单 | analysis/class,multi,compare-classes；基于返回值绘图 | server analytics 真实计算，并由 UI 绘图/筛选；班科过滤 | rbac-qa、qa-http、glass-visual-qa；保留图表为客户端真实渲染，不要求服务器绘制，不是空壳 |
| 学生档案、成长、目标、薄弱题型、试卷、训练 | students roster/uid/goals/growth-notes/papers/practices | 真实学生UID、学科/班范围；附件绑定；训练题教师输入 | business-audit-http、qa-http、audit-e2e；无成绩仍可读名册；原“搜索同类题”仅浏览器跳转，不等于AI真实查网页 |
| 学情预警、教学干预 | alerts GET/action PUT；interventions GET/POST/PUT | 真实成绩统计、有范围的学生关联和处理记录 | qa-http、rbac-qa；需实测无考试和错误日期/失效考试 |
| 家校沟通草稿、审核、复制/导出 | comms GET/PUT；comms/draft；ai stream | 真实模型协议后教师确认保存，隐私审查；不自动发出 | qa-http、ai-rbac-protocol、audit-e2e；未经审核不得复制；真实外部模型未验 |
| 报告、模板、导出和打印 | reports/preview,export；templates；多场分析旧前端Blob导出 | 真实计算报告CSV/XLSX/DOCX/HTML，审计；旧PDF其实打印HTML | business-audit-http 解析真的 OOXML / MIME / 分数；5.3 多场实际选择、授权边界、图表名单见 grade-complete53；报告生成核验见 business-fidelity53/HTTP/浏览器 |
| 数据备份/恢复/清除 | data/backup,restore,clear；旧历史回退禁用 | 后端校方专用，业务数据+附件校验，原备份不含auth/AI密钥 | qa-http、security-final、rbac-migration；业务备份恢复真实通过；双数据库5.2.1→5.3迁移一致快照与重启通过 |
| AI模型多配置/发现/测试、新会话/记忆/流式/普通/停止/重试、文件 | ai/profiles、discover、models、test；ai/chats、stream、stop | ai.sqlite3，owner+scope revision锁，保护密钥；SSRF/URL/上传校验；AI接口是真实转发 | ai-smoke、ai-rbac-protocol、ai-rbac-ui、ai-ui-audit，协议fixture非真实模型；外部搜题如无授权服务，必须不声称实现；微信直读无连接授权，不能以本地文件按钮冒充微信集成 |
| 设置：壁纸/主题/动效/密度/侧栏/提醒、密码/分数线 | 旧 localStorage + settings/auth API；5.3 新偏好接口 | 旧偏好仅本机、部分未按用户；真实考试规则后端；5.3账号作用域与重启 | 真实UI主题/切换/独立账号、错误请求；本地壁纸压缩、即时主题显示、透明度等属于合法客户端逻辑；账号偏好真正后端持久化，不必假装后台联网服务 |
| 原生启动、托盘、窗口、安装/卸载 | Windows Launcher/WebView2/本地启动令牌 | 安装的真实后端+公开独立本机数据目录 | 根代理负责原生安装验收；本代理实际浏览器不代替另台物理Windows测试 |

## 基线新增真实 HTTP 缺口（已反馈）

2026-12-31 独立 5.2.1：`tests/backend-completeness.cjs` 初跑 1 PASS、9 FAIL（部分重复同一根因）。实际确认：无考试全局搜索漏名册；日期/时间错误写库；个人/共享资源记录写了却查不到；CSV模板字面转义；禁用旧AI路由实际 HTTP500 而非明确501。跨班名册/档案、非校方备份/清理拒绝通过。所有数据均为虚构，并已清理临时隔离目录。5.3修复结果以测试日志为准。

## 5.3 开发中预检（非最终冻结）

- 新 `backend-completeness.cjs` 真实 HTTP 11/11；修复基线搜索、日期、课程时间、资源可读/共享、CSV下载、旧禁用路由。账号偏好 ownerId、恶意值400、跨账号409、重启恢复。
- `backend-migration-53.cjs` 实际5.2.1→5.3 真实双库：原IDs/范围和78分保留；旧AI聊天存在，但其他所有人不可读；双备份 integrity_check=ok，两个主库 user_version=530，复启动不重复。
- `backend-roundtrip-53.cjs` 预检6通过/2失败（同一失败：真实干预GET `canAccessSubject is not defined`），已经交责任开发修复，最终重跑；已经真实验证两场考试、小题补录/矛盾拒绝、目标基线实际60而非伪造99、成长/训练、分层作业、跨班综合数据拒绝。
- 三份公开入口源码未含调用旧501生成路由的字符串；最终再核查。

## 最终冻结验收（2026-12-31）

**29 个不同脚本/套件：全部最终通过或针对性重测通过。** 不能把重复脚本/测试组机械求和为独立功能数。所有 HTTP 和浏览器测试数据为虚构，未访问真实客户数据或调用真实收费模型。`frozen-source-sha256.txt` 记录网页及服务端文件最终冻结 SHA256，完整原始日志/退出状态同目录。

| 最终命令（项目根运行） | 最终实际退出码与覆盖 |
|---|---|
| `node tests/rbac-qa.cjs` | 0；严格角色、跨班/科、78→83两次审批，停用与重启 |
| `node tests/rbac-auth-hierarchy.cjs` | 0；注册、分组、上级权限边界、密码与停用 |
| `node tests/rbac-business.cjs` | 0；正式成绩补录/审批/日志/重启 |
| `node tests/audit-auth.cjs` | 0；新登录、运行中撤权拒绝、无越权数据行 |
| `node tests/native-setup-auth.cjs` | 0；原生首次令牌缺失/错误/重复拒绝，只一次合法 |
| `node tests/rbac-migration.cjs` | 0；实际5.0.1原10位密码和旧授权不扩，备份/迁移重启 |
| `node tests/backend-migration-53.cjs` | 0；实际5.2.1→5.3，成绩78/UID/账号/AI局部会话不丢，双数据库备份 integrity_check OK，user_version=530、无重复备份 |
| `node tests/business-audit-http.cjs` | 0；6组真实功能，包括协作通知、课时、请假、试题、CSV导入、OOXML下载、重启 |
| `node tests/security-final.cjs` | 0；单数据目录锁、密钥一致性、缺密钥拒绝、恢复后正常 |
| `node tests/backend-completeness.cjs` | 0；11/11，前期6类缺口全部通过；账号偏好与恶意请求/不同账号隔离/重启 |
| `node tests/backend-roundtrip-53.cjs` | 0；8/8，真两次成绩、小题、目标的真实基线、干预、作业、学生成长/训练、综合分析及重启 |
| `node tests/business-fidelity53.cjs` | 0；8/8，周报、家长会预览/无副作用、个人模板等新后端 |
| `node server/business-smoke.cjs` | 0；核心业务、真实草稿、事务回滚、业务备份/RBAC/附件字节 |
| `node tests/qa-http.cjs` | 0；实际核心HTTP、权限、数据、协议层AI、网络错误与重启；报告明确非真实供应商、非全按钮 |
| `node tests/ai-smoke.cjs` | 0；加密模型配置、真实SSE协议、上下文/停/异常/网络/重启（本地协议桩） |
| `node tests/ai-rbac-protocol.cjs` | 0；普通与流式模型协议、owner与scope、防权限变更读旧对话/撤权 |
| `python tests/ai-rbac-ui.py` | 0；真实浏览器普通/流式模型协议、界面呈现、权限 |
| `python tests/ai-ui-audit.py` | 0；附件与最后模型选择、重启真实恢复 |
| `python tests/ai-completeness-ui.py` | 0；Office附件解析真实内容、普通模型协议产生受控建议、教师确认后创建真实计划/回读、幂等、拒绝虚构shell工具 |
| `python tests/audit-e2e.py` | 0；22 PASS、0 FAIL、2未验证：真实UI业务主流程、22项跨菜单操作及返回的HTTP trace；外部真实模型/另一客户Windows未验 |
| `python tests/audit-customer-ui.py` | 0；9组真实客户路径、无JS异常 |
| `python tests/qa-ui.py` | 0；19个PASS记录，实际UI主流程与限制明确 |
| `python tests/rbac-grade-ui.py` | 0；4组，教师申请、班管审批、组长直改/日志、证明、权限、无JS异常 |
| `python tests/rbac-login-ui.py` | 首次10秒等待超时，正常重复运行并延长真实UI等待至20秒后 exit0，6/6，停用/重设密码撤销真实会话；原失败保留 |
| `python tests/glass-auth-ui.py` | 0；桌面/移动实际登录/注册卡片、先选年级后班级、键盘与密码检查，截图 |
| `python tests/grade-complete53.py` | 0；6组，题目明细实际写入、弱项、名单、错误请求、权限、重启 |
| `python tests/account-pref-ui.py` | 0；4组，班级管理员选择年级/班级、同浏览器两账号偏好隔离、刷新与重启、无JS异常 |
| `python tests/backend-xlsx-browser.py` | 0；5/5，真实XLSX双工作表/选择，HTTP preview/commit、86与0，日期ISO，拒公式，重启均值43（不是静态表） |
| `python tests/glass-visual-qa.py --root <项目> --output <证据目录> --label after --quick`；`... --label seg-retest --seg-only` | 初次fixture NORMAL优先级无效；改真实合法 MEDIUM后57 PASS、1 FAIL、56张截图、0 JS/5xx；唯一旧强制点击跳过遮挡/渲染时序。正常点击专项连续3次真实标签切换及220ms动画PASS、最终0.1875px对齐，专项 exit0。其他实际浅深、移动、角色、键盘、抽屉、导航无横溢。保留全部初始日志，不伪造全绿。 |

### 明确未验证、限制与合规说明
- 真实外部大模型API Key 无授权凭证，因此实际供应商请求、余额费用、语义质量、其模型真实可用性均未验，不能把本地HTTP协议桩称作实际大模型。已验证真实服务转发协议、会话、错误、权限、文件内容传输和受控操作链，不返回伪造成功。
- 原生软件安装/首次启动/外框、托盘、最大化恢复由根代理实际另验；本 QA 的浏览器与独立数据库未宣称覆盖另一台无开发环境的真实客户Windows。
- 外部试题搜索仍取决于可配置真实外部搜索源/服务；浏览器搜索跳转不叫AI自动网页检索结果。微信文件只能真实手动文件选择/上传，若无微信授权连接则不称作微信内自动直读，也不能称实际外部消息已发给家长。
- 本地主题即时渲染、图表、Excel客户端解析均为合法客户端功能，并由服务器实际授权、校验/数据支持；无需把浏览器绘图/操作系统文件选择伪装成后台服务功能。
- 测试为广泛核心业务链、主要按钮和异常/权限测试，但未穷举每个可能输入、每个浏览器/设备、所有时区/地区、长期并发/压力、完全无编程基础的独立用户机。正式交付外部模型配置与真实客户试点仍需验收。
- 公开前端源码三入口未出现已禁用旧501的调用字符串。所有实际请求与数据库测试仍限虚构测试实例。
