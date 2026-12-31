<p align="center">
  <img src="assets/banner.svg" width="100%" alt="ClassLens Full-Stack Teacher Workbench">
</p>

<h1 align="center">ClassLens (班镜)</h1>

<p align="center">
  <strong>A self-hosted, full-stack teaching and homeroom workbench with SQLite persistence, role-based access control, exam analytics, and streaming multi-model AI.</strong>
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
  <img src="assets/dashboard.png" width="100%" alt="ClassLens Unified Dashboard">
</p>

---

## What ClassLens Does

Spreadsheets tell you who scored what on Friday's exam. They do not tell you who has slipped three tests in a row, which question types tripped up half the class, how to talk with parents without triggering anxiety, or which homeroom tasks are still overdue tomorrow morning.

ClassLens brings daily teaching operations, grade analytics, student portfolios, parent communication review, and a streaming multi-model AI assistant into one self-hosted application that runs locally on a teacher's machine or a school LAN server.

- **Real backend & database**: Node.js 22 + Express + SQLite 3 (WAL mode) with isolated student PII storage and ACID persistence across restarts.
- **Real streaming multi-model AI**: Connects to OpenAI-compatible gateways (DeepSeek, Qwen, Kimi, GLM, OpenAI), Anthropic Claude, Google Gemini, or local Ollama/vLLM via real SSE streaming, multi-turn conversation memory, history persistence, and immediate generation abort.
- **Server-side key & privacy protection**: LLM API keys are encrypted at rest with `AES-256-GCM` on the server and never sent back to the browser in plaintext. Student names and IDs are replaced with aliases before leaving the server and restored inline during streaming.
- **Authentication & RBAC isolation**: Scrypt password hashing, HttpOnly sessions, and strict class/subject isolation across school admins, grade leads, homeroom teachers, and subject teachers, backed by audit logs.
- **Zero-setup Windows full-stack package & Docker support**: Ships both a self-contained Windows x64 package (bundled Node 22 runtime + native WebView2 desktop launcher + full backend) and cross-platform Node/Docker server deployment packages.

---

## Quick Start

### Option 1: Self-Contained Windows x64 Full-Stack Package
Unzip `ClassLens-v5.0.0-Windows-x64-FullStack.zip` and double-click `ClassLens.exe`. No local Node.js installation or developer setup is needed.

### Option 2: Run from Source (Node.js >= 22.5)
```bash
git clone https://github.com/whukkk/ClassLens.git
cd ClassLens
npm install
npm run db:init
npm start
```
Open `http://127.0.0.1:3210` to complete the first-run school administrator setup.

### Option 3: Docker Compose
```bash
cp .env.example .env
docker compose up -d --build
```

---

## Documentation

- [User Manual (CN)](docs/USER_MANUAL.md)
- [Model Configuration Guide (CN)](docs/MODEL_CONFIG.md)
- [Deployment & Maintenance Guide (CN)](docs/DEPLOYMENT.md)
- [Acceptance Test Report & Unverified Items (CN)](docs/TEST_REPORT.md)
