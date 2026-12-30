# st-play — SillyTavern 无头命令行游玩与 AI 自动测卡工具

> **让任意 AI Agent（Claude Code / Antigravity / Cursor / Codex / OpenClaw 等）直接通过命令行在后台玩 SillyTavern 角色卡。零依赖、无需 `npm install`、不抢鼠标、不截屏，100% 走真实酒馆的世界书、预设、正则与存档。**

---

## ⚡ 喂给 AI Agent 一键安装（最简单）

把本仓库链接直接发给你的 AI Agent 并说：

> 「请阅读 `https://github.com/smslsz/st-play`，帮我把 `st-play` 下载到本地并跑一遍 `node st-play.mjs doctor` 确认能连上我的本地酒馆。」

---

## ✨ 为什么需要它？

- **100% 还原真实酒馆环境**：SillyTavern 是重前端架构（世界书蓝绿灯、递归扫描、`depth_prompt`、预设、正则、MVU 变量都在浏览器前端拼接）。`st-play` 通过 CDP 操控系统自带的无头 Edge / Chrome，**不是粗糙的 API 模拟，所有前端机制与存档完整生效**。
- **零第三方依赖，无需 `npm install`**：不装 Playwright、不下载几百 MB 的 Chromium，只需 **Node.js 22+** 与电脑里已有的 **Edge / Chrome / Chromium**（Windows / macOS / Linux 全支持）。
- **极速、省 Token、不抢电脑、不误触安全过滤**：全程后台静默运行，不占鼠标键盘，不截屏发给视觉模型——既省去大量浏览器操作耗时，也彻底杜绝内置浏览器截到其他角色卡封面而意外触发安全过滤中断。
- **专为「纯盲玩测卡」打造**：开一个全新空白对话，让 AI Agent 仅通过 `st-play` 收发纯文本、禁止读取本地卡文件，就能模拟 100% 零剧透的真人玩家打完一整局并输出测卡报告。

---

## 🤖 给 AI Agent 的自动安装与操作指南（Agent Quickstart）

> 如果你是 AI Coding Agent，请直接按以下步骤帮用户完成安装、体检与使用：

### 1. 一键下载安装（无需 `npm install`）
任选一种方式下载到本地目录（例如 `./st-play`）：

- **方式 A（有 Git）**：
  ```bash
  git clone https://github.com/smslsz/st-play.git
  cd st-play
  ```
- **方式 B（无 Git，单文件秒下，macOS / Linux / Git Bash）**：
  ```bash
  mkdir -p st-play && cd st-play
  curl -fsSL https://raw.githubusercontent.com/smslsz/st-play/main/st-play.mjs -o st-play.mjs
  ```
- **方式 C（Windows PowerShell 单文件秒下）**：
  ```powershell
  New-Item -ItemType Directory -Force st-play | Out-Null
  Invoke-WebRequest -Uri "https://raw.githubusercontent.com/smslsz/st-play/main/st-play.mjs" -OutFile "st-play\st-play.mjs"
  cd st-play
  ```

### 2. 环境体检
在 `st-play` 目录运行体检命令（**注意**：因需要访问本机 `127.0.0.1:8000` 和无头浏览器 CDP 端口 `9222`，如果你的终端默认处于无网络沙盒中，请开启允许本机回环网络 / 沙盒外执行）：

```bash
node st-play.mjs doctor
```

根据返回的 JSON 自动处理：
- `"ok": true` → 环境完全就绪，直接跳到第 3 步开始玩。
- `"status": 401` → 用户的 SillyTavern 开启了 HTTP Basic Auth，向用户询问账号密码后执行：
  ```bash
  node st-play.mjs init --url http://127.0.0.1:8000 --user <用户名> --pass <密码>
  ```
- `reachable: false` → 提示用户先启动本地 SillyTavern 服务（若端口不是 `8000`，用 `init --url` 修改）。
- `browserExecutable` 为空 → 提示安装 Edge / Chrome，或设置环境变量 `ST_BROWSER=<浏览器路径>`。
- Node 版本低于 22 → 提示升级至 **Node.js 22+**（脚本依赖原生 `fetch` 与 `WebSocket`）。

### 3. 标准游玩 / 测卡流程
```bash
# ① 启动后台无头浏览器并自动尝试连接酒馆 API
node st-play.mjs start

# ② 打开目标角色卡（二选一）
node st-play.mjs open-char <角色名关键词>
# 或打开首页「最近的聊天」中最新/匹配的一项：
node st-play.mjs open-recent [关键词]

# ③ 开启全新测试存档（不污染原存档）并打印第 1 楼开场白
node st-play.mjs newchat

# ④ 如有多个开场白，可切换
node st-play.mjs swipe next

# ⑤ 循环对话（多行/含引号中文文本强烈建议写入临时文件用 --file 发送，避免 Shell 转义丢字）
node st-play.mjs send --file ./reply.txt
# 或单行短回复：
node st-play.mjs send "你的第一人称玩家回复"

# ⑥ 随时查看状态或回看最新 N 楼
node st-play.mjs status
node st-play.mjs read 2

# ⑦ 测完关闭后台无头浏览器
node st-play.mjs stop
```

### 4. 给 Agent 的关键注意事项
- **盲玩防作弊**：当用户要求「盲玩测试」时，**严禁**读取、搜索用户本地的角色卡 PNG/JSON、世界书或创作文档，仅依据 `st-play.mjs` 在终端输出的纯文本自然反应。
- **提醒关闭生图插件**：如果用户酒馆装了自动生图扩展，测纯文字剧情前可先提醒用户关闭生图开关，省去生图额度与耗时。

---

## 📖 完整命令速查表

| 命令 | 作用 |
| :--- | :--- |
| `node st-play.mjs doctor` | 一键体检 Node 版本、本地浏览器、配置与 SillyTavern 连通性 |
| `node st-play.mjs init [--url ...] [--user ...] [--pass ...] [--port 9222]` | 生成或更新本地 `st-play.config.json`（不填的参数保持默认） |
| `node st-play.mjs start` | 后台启动无头浏览器、加载酒馆并尝试自动连接 API |
| `node st-play.mjs status` | 查看当前角色名、楼层数、模型名、API 连接状态与最近聊天列表 |
| `node st-play.mjs open-recent [关键词]` | 打开首页「最近的聊天」中最新或匹配关键词的一条记录 |
| `node st-play.mjs open-char <关键词>` | 按名称直接切换到角色库中的指定角色卡 |
| `node st-play.mjs newchat` | 对当前角色卡开启全新空聊天并输出开场白 |
| `node st-play.mjs swipe [next\|prev]` | 切换多开场白，或重 roll 最新一楼 AI 回复 |
| `node st-play.mjs read [N]` | 读取最新 `N` 楼纯文本（默认 1，自动展开 `<details>` 文本折叠块，过滤插件 iframe） |
| `node st-play.mjs send "文本"` | 发送回复、等待 AI 流式生成完毕并输出完整回复 |
| `node st-play.mjs send --file <路径>` | 从 UTF-8 文本文件读取并发送回复（**推荐多行长文本使用**） |
| `node st-play.mjs send --stdin` | 从标准输入读取并发送回复 |
| `node st-play.mjs stop` | 优雅关闭后台无头浏览器进程 |

### 环境变量覆盖（可选）
`ST_URL`、`ST_USER`、`ST_PASS`、`ST_CDP_PORT`、`ST_BROWSER`、`ST_TIMEOUT_MS`、`ST_PROFILE_DIR`

---

## 🎯 零剧透盲玩测卡提示词模板

仓库内置了开箱即用的盲玩提示词，见 [BLIND_PLAYTEST_PROMPT.md](./BLIND_PLAYTEST_PROMPT.md)，开一个新对话复制发送即可。

---

## 🔧 常见问题排查

1. **返回 `401 Unauthorized`**：酒馆开启了 Basic Auth，运行 `node st-play.mjs init --user 账号 --pass 密码` 写入本地配置即可（脚本通过 CDP 请求头注入鉴权，地址栏保持干净，不会引发 Chromium ES Module 报错）。
2. **提示 `酒馆 API 未连接`**：请先在浏览器中确认酒馆主 API 密钥与模型配置正常；`start` / `open-char` 会自动尝试点一次连接按钮。
3. **AI Agent 提示连不上 `127.0.0.1`**：绝大多数 AI Agent 的默认命令沙盒禁用了本机回环网络，批准沙盒外执行即可正常通信。
4. **需要多开并发测试**：通过 `--port 9223` 或环境变量 `ST_CDP_PORT=9223` 指定不同 CDP 端口即可。
5. **隐私提醒**：`st-play.config.json` 与 `.st-play-profile/` 已加入 `.gitignore`，仅保存在本地，切勿提交到公开仓库。
