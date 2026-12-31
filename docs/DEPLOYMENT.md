# 班镜 ClassLens 部署与维护说明

班镜提供 **Windows 全栈桌面版**、**跨平台服务端包（Node.js）** 与 **Docker 容器部署** 三种正式交付方式。所有方式均运行完整的独立后端服务与本地 SQLite 数据库。

## 一、运行环境要求

| 部署方式 | 系统要求 | 额外前置依赖 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **Windows 全栈桌面包** | Windows 10 / 11 (64 位) | 无需安装 Node.js；仅需系统自带 Microsoft Edge WebView2 Runtime | 教师或班主任个人电脑开箱即用 |
| **服务端独立部署包** | Windows / Linux / macOS | Node.js `>= 22.5.0` | 学校教务内网服务器多人共用 |
| **Docker Compose 部署** | 任意支持 Docker 的 Linux / Windows 主机 | Docker Engine + Docker Compose | 校园机房标准化容器托管 |

## 二、方式 A：Windows 全栈桌面包（零开发环境推荐）

1. 解压 `ClassLens-v5.0.0-Windows-x64-FullStack.zip` 到任意固定目录（例如 `D:\ClassLens\`，请勿放在压缩包预览目录中直接运行）。
2. 双击目录中的 `ClassLens.exe`。
3. 程序会自动启动内置 Node.js 后端服务与 SQLite 数据库，待健康检查通过后打开桌面工作台窗口。
4. 首次打开按向导设置学校名称与管理员账号即可使用；关闭窗口时程序会自动安全关闭后端进程并刷盘数据库。
5. 所有业务数据默认保存在同级 `data\` 目录下，定期复制整个 `data\` 文件夹即可完成冷备份。

## 三、方式 B：跨平台服务端独立部署（学校局域网多人使用）

1. 解压 `ClassLens-v5.0.0-Server-Package.zip` 到目标目录。
2. 如需修改监听地址或端口，复制 `.env.example` 为 `.env`：
   ```ini
   # 仅本机使用保持 127.0.0.1；允许校园局域网其他老师通过浏览器访问改为 0.0.0.0
   HOST=0.0.0.0
   PORT=3210
   CLASSLENS_DATA_DIR=./data
   ```
3. 启动服务：
   - **Windows**：直接双击目录中的 `Start-ClassLens.bat`（或运行 `scripts\start-windows.bat`），脚本会自动安装缺失依赖、初始化 SQLite 数据库并打开浏览器。
   - **Linux / macOS**：
     ```bash
     chmod +x scripts/start-linux-mac.sh
     ./scripts/start-linux-mac.sh
     ```
4. 局域网内其他教师直接在浏览器访问 `http://<服务器局域网IP>:3210`，使用管理员在「权限管理」中为其分配的账号登录即可。

## 四、方式 C：Docker Compose 一键部署

```bash
cp .env.example .env
docker compose up -d --build
```

检查服务健康状态：
```bash
curl http://127.0.0.1:3210/api/health
```
返回 `{"status":"ok", ...}` 即表示服务与 SQLite 数据库均已就绪。所有持久化数据映射在宿主机 `./data` 目录。

## 五、数据目录结构与日常维护

默认数据目录（`data/`）包含以下内容：

```text
data/
├── classlens.db          # SQLite 主数据库（WAL 模式）
├── .master.key           # 自动生成的 256 位主密钥（用于加密大模型 API Key）
├── uploads/
│   ├── papers/           # 上传的试卷原件
│   └── proofs/           # 成绩修正证明附件
└── logs/
    └── classlens-YYYY-MM-DD.log  # 按日滚动的结构化脱敏运行日志
```

### 备份与迁移建议
1. **整目录冷备（推荐）**：停止服务后完整复制 `data/` 目录（含 `classlens.db`、`.master.key` 和 `uploads/`），恢复时原样放回即可保留全部账号、模型加密配置与试卷原件。
2. **界面在线备份**：管理员在「系统设置」导出 JSON 业务备份，用于快速迁移班级、学生、考试与教务记录（不含登录密码和模型密钥）。
3. **环境变量管理主密钥**：生产服务器建议在 `.env` 中显式设置 `CLASSLENS_ENCRYPTION_KEY`（64 位十六进制随机字符串）并妥善归档；若丢失 `.master.key` 或更换该值，只需在「系统设置」重新填写一次模型 API Key 即可，不影响其他业务数据。

### 常见运维排障
- **端口被占用**：修改 `.env` 中的 `PORT=3211` 后重启服务。
- **HTTPS 反向代理部署**：在 Nginx / Caddy 后方以 HTTPS 对外提供服务时，在 `.env` 设置 `CLASSLENS_COOKIE_SECURE=1` 以启用安全 Cookie 标记，并确保 Nginx 对 `/api/ai/conversations/` 关闭响应缓冲（`proxy_buffering off;`）以保证流式输出实时到达浏览器。
- **查看故障日志**：打开 `data/logs/` 下当天的 `.log` 文件即可查看接口状态、耗时与错误堆栈（密钥与密码已自动脱敏）。
