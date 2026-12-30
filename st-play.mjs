#!/usr/bin/env node
/**
 * st-play (SillyTavern Headless Playtest CLI)
 * 零依赖 SillyTavern 无头命令行游玩/测卡工具
 * 仅需 Node.js 22+ 与系统自带 Edge / Chrome / Chromium（无需 npm install）
 *
 * 完整命令请运行: node st-play.mjs help
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(__dirname, 'st-play.config.json');

const DEFAULT_CONFIG = {
  url: 'http://127.0.0.1:8000',
  username: '',
  password: '',
  cdpPort: 9222,
  profileDir: path.join(__dirname, '.st-play-profile'),
  timeoutMs: 180000,
};

function checkNodeVersion() {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 22 || typeof WebSocket === 'undefined' || typeof fetch === 'undefined') {
    throw new Error(`当前 Node.js 版本为 v${process.versions.node}，需要 Node.js >= 22.0.0（需内置 WebSocket 与 fetch）。`);
  }
}

function loadConfig() {
  let fileCfg = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      fileCfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (err) {
      console.error(`[st-play] 配置文件解析失败 (${CONFIG_PATH}):`, err.message);
    }
  }
  const profileDir = process.env.ST_PROFILE_DIR
    || (fileCfg.profileDir ? path.resolve(__dirname, fileCfg.profileDir) : DEFAULT_CONFIG.profileDir);
  return {
    ...DEFAULT_CONFIG,
    ...fileCfg,
    url: (process.env.ST_URL || fileCfg.url || DEFAULT_CONFIG.url).replace(/\/+$/, ''),
    username: process.env.ST_USER ?? fileCfg.username ?? DEFAULT_CONFIG.username,
    password: process.env.ST_PASS ?? fileCfg.password ?? DEFAULT_CONFIG.password,
    cdpPort: Number(process.env.ST_CDP_PORT || fileCfg.cdpPort || DEFAULT_CONFIG.cdpPort),
    timeoutMs: Number(process.env.ST_TIMEOUT_MS || fileCfg.timeoutMs || DEFAULT_CONFIG.timeoutMs),
    profileDir,
  };
}

function findBrowserExecutable() {
  if (process.env.ST_BROWSER && fs.existsSync(process.env.ST_BROWSER)) {
    return process.env.ST_BROWSER;
  }

  const platform = os.platform();
  const candidates = [];

  if (platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    candidates.push(
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      localApp && path.join(localApp, 'Google\\Chrome\\Application\\chrome.exe'),
      localApp && path.join(localApp, 'Microsoft\\Edge\\Application\\msedge.exe'),
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    );
  } else if (platform === 'darwin') {
    candidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    );
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/microsoft-edge',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
      '/snap/bin/chromium',
    );
  }

  for (const p of candidates.filter(Boolean)) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getCdpVersion(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function getCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`无法获取 CDP 页面列表: HTTP ${res.status}`);
  return await res.json();
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.ws = null;
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), 8000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      this.ws.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error(`CDP WebSocket 错误: ${e.message || e}`)); }, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP Error (${msg.error.code}): ${msg.error.message}`));
        else resolve(msg.result);
      }
    });
    this.ws.addEventListener('close', (ev) => {
      for (const { reject } of this.pending.values()) {
        reject(new Error(`CDP WebSocket 已关闭 (code=${ev.code}, reason=${ev.reason || 'none'})`));
      }
      this.pending.clear();
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const desc = res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS 执行异常';
      throw new Error(desc);
    }
    return res.result?.value;
  }

  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function ensureBrowserRunning(cfg) {
  let ver = await getCdpVersion(cfg.cdpPort);
  if (!ver) {
    const exe = findBrowserExecutable();
    if (!exe) {
      throw new Error('未找到本地 Edge / Chrome / Chromium。请安装浏览器，或通过环境变量 ST_BROWSER 指定可执行文件路径。');
    }
    fs.mkdirSync(cfg.profileDir, { recursive: true });
    const args = [
      '--headless=new',
      `--remote-debugging-port=${cfg.cdpPort}`,
      '--remote-allow-origins=*',
      `--user-data-dir=${cfg.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--window-size=1280,900',
      'about:blank',
    ];
    if (os.platform() === 'linux') {
      args.push('--no-sandbox');
    }
    const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
    child.unref();

    for (let i = 0; i < 40; i++) {
      await sleep(250);
      ver = await getCdpVersion(cfg.cdpPort);
      if (ver) break;
    }
    if (!ver) throw new Error(`无头浏览器启动失败（CDP 端口 ${cfg.cdpPort} 无响应）。`);
  }
  return ver;
}

async function setupCdpSession(wsUrl, cfg) {
  const cdp = new CdpClient(wsUrl);
  await cdp.connect();
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Network.enable');

  // 通过请求头注入 Basic Auth，保持地址栏 URL 干净，避免 ES Module 初始化异常
  if (cfg.username || cfg.password) {
    const token = Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64');
    await cdp.send('Network.setExtraHTTPHeaders', {
      headers: { Authorization: `Basic ${token}` },
    });
  }
  return cdp;
}

async function waitUntilSillyTavernReady(cdp) {
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    try {
      const state = await cdp.eval(`(() => {
        const title = document.title || '';
        const bodyText = (document.body?.innerText || '').slice(0, 200);
        if (/401|Unauthorized/i.test(title) || /^Unauthorized/i.test(bodyText.trim())) {
          return { authError: true };
        }
        const pre = document.getElementById('preloader');
        const preHidden = !pre || getComputedStyle(pre).display === 'none' || getComputedStyle(pre).opacity === '0';
        const ta = document.getElementById('send_textarea');
        return { ready: Boolean(preHidden && ta) };
      })()`);
      if (state?.authError) {
        throw new Error('SillyTavern 返回 401 Unauthorized！请运行 `node st-play.mjs init --user 用户名 --pass 密码` 配置 Basic Auth 凭据。');
      }
      if (state?.ready) break;
    } catch (err) {
      if (String(err.message).includes('401 Unauthorized')) throw err;
    }
    await sleep(400);
  }
  await sleep(600);
  return cdp;
}

async function connectToSillyTavern(cfg) {
  await ensureBrowserRunning(cfg);
  const targets = await getCdpTargets(cfg.cdpPort);
  const stOrigin = new URL(cfg.url).origin;

  let pageTarget = targets.find((t) => t.type === 'page' && t.url && t.url.startsWith(stOrigin));
  if (!pageTarget) {
    pageTarget = targets.find((t) => t.type === 'page');
  }
  if (!pageTarget) {
    const res = await fetch(`http://127.0.0.1:${cfg.cdpPort}/json/new?about:blank`, { method: 'PUT' });
    pageTarget = await res.json();
  }

  let cdp = await setupCdpSession(pageTarget.webSocketDebuggerUrl, cfg);
  const currentUrl = await cdp.eval('location.href');

  if (!currentUrl || !currentUrl.startsWith(stOrigin)) {
    try {
      await cdp.send('Page.navigate', { url: cfg.url });
    } catch {}
    cdp.close();

    let newPage = null;
    for (let i = 0; i < 25; i++) {
      await sleep(300);
      const newTargets = await getCdpTargets(cfg.cdpPort);
      newPage = newTargets.find((t) => t.type === 'page' && t.url && t.url.startsWith(stOrigin));
      if (newPage) break;
    }
    if (!newPage) throw new Error(`导航至 ${cfg.url} 失败，请确认 SillyTavern 服务已启动。`);
    cdp = await setupCdpSession(newPage.webSocketDebuggerUrl, cfg);
  }

  return await waitUntilSillyTavernReady(cdp);
}

async function getStatus(cdp) {
  return await cdp.eval(`(() => {
    const ctx = window.SillyTavern?.getContext?.();
    const charName = ctx?.name2 || document.querySelector('#chat .mes[is_user="false"] .name_text')?.textContent?.trim() || '(未打开角色)';
    const mesEls = Array.from(document.querySelectorAll('#chat .mes'));
    const ta = document.getElementById('send_textarea');
    const placeholder = ta?.getAttribute('placeholder') || '';
    const apiDisconnected = /未连接|Not connected|disconnected/i.test(placeholder)
      || Boolean(document.querySelector('#api_button .fa-exclamation-triangle:not([style*="display: none"])'));
    const model = document.querySelector('#model_google_select')?.value
      || document.querySelector('#model_openai_select')?.value
      || document.querySelector('#model_claude_select')?.value
      || document.querySelector('#model_custom_select')?.value
      || '';
    const stopBtn = document.getElementById('mes_stop');
    const isGenerating = Boolean(stopBtn && getComputedStyle(stopBtn).display !== 'none');
    const recentChats = Array.from(document.querySelectorAll('.recentChat'))
      .slice(0, 5)
      .map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80));
    return {
      url: location.href,
      character: charName,
      onWelcomeScreen: charName === 'SillyTavern System' || charName === '(未打开角色)',
      messageCount: mesEls.length,
      lastMesId: mesEls.length ? Number(mesEls[mesEls.length - 1].getAttribute('mesid')) : -1,
      apiConnected: !apiDisconnected,
      placeholder,
      model,
      isGenerating,
      recentChats,
    };
  })()`);
}

async function ensureApiConnected(cdp) {
  let st = await getStatus(cdp);
  if (st.apiConnected) return st;

  await cdp.eval(`(() => {
    const candidates = [
      'api_button_openai',
      'api_button_textgenerationwebui',
      'api_button_kobold',
      'api_button_novel',
      'api_button',
    ];
    for (const id of candidates) {
      const btn = document.getElementById(id);
      if (btn) { btn.click(); break; }
    }
  })()`);

  for (let i = 0; i < 20; i++) {
    await sleep(500);
    st = await getStatus(cdp);
    if (st.apiConnected) return st;
  }
  return st;
}

async function readMessages(cdp, count = 1) {
  return await cdp.eval(`((n) => {
    const els = Array.from(document.querySelectorAll('#chat .mes'));
    const slice = els.slice(-Math.max(1, n));
    return slice.map((el) => {
      const mesid = Number(el.getAttribute('mesid'));
      const isUser = el.getAttribute('is_user') === 'true';
      const name = el.querySelector('.name_text')?.textContent?.trim() || (isUser ? 'User' : 'AI');
      const swipeInfo = el.querySelector('.swipes-counter')?.textContent?.trim() || '';
      const mesText = el.querySelector('.mes_text');
      if (!mesText) return { mesid, isUser, name, swipeInfo, text: '', details: [] };

      const clone = mesText.cloneNode(true);
      const detailsList = [];
      for (const det of Array.from(clone.querySelectorAll('details'))) {
        const summary = det.querySelector('summary')?.textContent?.trim() || '折叠内容';
        const hasOnlyIframe = det.querySelector('iframe') && det.textContent.replace(summary, '').trim().length < 5;
        if (!hasOnlyIframe) {
          det.open = true;
          const bodyClone = det.cloneNode(true);
          bodyClone.querySelector('summary')?.remove();
          const bodyText = bodyClone.textContent.trim();
          if (bodyText) detailsList.push({ summary, content: bodyText });
        }
        det.remove();
      }
      for (const bad of Array.from(clone.querySelectorAll('script, style, iframe'))) bad.remove();
      const text = clone.innerText ? clone.innerText.trim() : clone.textContent.trim();
      return { mesid, isUser, name, swipeInfo, text, details: detailsList };
    });
  })(${Number(count)})`);
}

function formatMessage(m) {
  const roleTag = m.isUser ? '玩家' : '角色';
  const swipeTag = m.swipeInfo ? ` | 开场/分支 ${m.swipeInfo}` : '';
  let out = `=== [第 ${m.mesid} 楼 | ${roleTag}: ${m.name}${swipeTag}] ===\n${m.text}`;
  if (m.details && m.details.length > 0) {
    for (const d of m.details) {
      out += `\n\n--- [${d.summary}] ---\n${d.content}`;
    }
  }
  return out;
}

async function openRecentChat(cdp, keyword = '') {
  const clicked = await cdp.eval(`((kw) => {
    const items = Array.from(document.querySelectorAll('.recentChat'));
    if (!items.length) return { ok: false, reason: '当前页面未找到首页「最近的聊天」列表（可能已在角色聊天中，可直接运行 read 或 status 查看）' };
    let target = items[0];
    if (kw) {
      const found = items.find((el) => (el.innerText || '').includes(kw));
      if (!found) {
        const available = items.slice(0, 8).map((el) => (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 40));
        return { ok: false, reason: '未找到包含 "' + kw + '" 的最近聊天。可用列表: ' + available.join(' | ') };
      }
      target = found;
    }
    const label = (target.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
    target.click();
    return { ok: true, label };
  })(${JSON.stringify(keyword)})`);

  if (!clicked.ok) throw new Error(clicked.reason);

  for (let i = 0; i < 30; i++) {
    await sleep(400);
    const st = await getStatus(cdp);
    if (!st.onWelcomeScreen && st.messageCount > 0) {
      return { ...clicked, status: st };
    }
  }
  return { ...clicked, status: await getStatus(cdp) };
}

async function openCharacterByName(cdp, keyword) {
  if (!keyword) throw new Error('请提供角色名关键词，例如: node st-play.mjs open-char <角色名>');
  const res = await cdp.eval(`(async (kw) => {
    const ctx = window.SillyTavern?.getContext?.();
    if (!ctx || !Array.isArray(ctx.characters)) {
      return { ok: false, reason: '无法访问 SillyTavern 上下文角色列表' };
    }
    const idx = ctx.characters.findIndex((c) => (c.name || '').includes(kw));
    if (idx === -1) {
      return { ok: false, reason: '未在角色库中找到包含 "' + kw + '" 的角色卡' };
    }
    const name = ctx.characters[idx].name;
    if (typeof ctx.selectCharacterById === 'function') {
      await ctx.selectCharacterById(idx);
      return { ok: true, name };
    }
    const el = document.querySelector('.character_select[chid="' + idx + '"]');
    if (el) {
      el.click();
      return { ok: true, name };
    }
    return { ok: false, reason: '找到角色 "' + name + '" 但无法触发切换方法' };
  })(${JSON.stringify(keyword)})`);

  if (!res.ok) throw new Error(res.reason);
  for (let i = 0; i < 25; i++) {
    await sleep(400);
    const st = await getStatus(cdp);
    if (!st.onWelcomeScreen && st.messageCount > 0) break;
  }
  return res;
}

async function sendMessage(cdp, text, timeoutMs) {
  const st = await ensureApiConnected(cdp);
  if (st.onWelcomeScreen || st.messageCount === 0) {
    throw new Error('当前停留在欢迎页或未打开角色卡！请先运行 `node st-play.mjs open-recent` 或 `open-char <角色名>`。');
  }
  if (!st.apiConnected) {
    throw new Error(`酒馆 API 未连接（输入框提示: "${st.placeholder}"），请先在 SillyTavern 网页确认 API 密钥与模型配置。`);
  }

  const prevCount = st.messageCount;
  const prevLastId = st.lastMesId;

  const injected = await cdp.eval(`((msg) => {
    const ta = document.getElementById('send_textarea');
    const btn = document.getElementById('send_but');
    if (!ta || !btn) return false;
    ta.focus();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value')?.set;
    if (setter) setter.call(ta, msg);
    else ta.value = msg;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.dispatchEvent(new Event('change', { bubbles: true }));
    btn.click();
    return true;
  })(${JSON.stringify(text)})`);

  if (!injected) throw new Error('未能找到发送输入框或发送按钮。');

  const deadline = Date.now() + timeoutMs;
  let seenAiReply = false;
  let lastLen = -1;
  let stableTicks = 0;

  while (Date.now() < deadline) {
    await sleep(600);
    const state = await cdp.eval(`(() => {
      const els = Array.from(document.querySelectorAll('#chat .mes'));
      const last = els[els.length - 1];
      const stopBtn = document.getElementById('mes_stop');
      const stopVisible = Boolean(stopBtn && getComputedStyle(stopBtn).display !== 'none');
      const lastIsUser = last ? last.getAttribute('is_user') === 'true' : true;
      const lastId = last ? Number(last.getAttribute('mesid')) : -1;
      const lastTextLen = last ? (last.querySelector('.mes_text')?.textContent?.trim().length || 0) : 0;
      const toastErr = Array.from(document.querySelectorAll('.toast-error .toast-message'))
        .map((x) => x.textContent.trim()).filter(Boolean);
      return { count: els.length, lastId, lastIsUser, lastTextLen, stopVisible, toastErr };
    })()`);

    if (!state.lastIsUser && (state.count > prevCount + 1 || state.lastId > prevLastId + 1)) {
      seenAiReply = true;
    }

    if (seenAiReply) {
      if (!state.stopVisible && state.lastTextLen > 0) {
        if (state.lastTextLen === lastLen) {
          stableTicks++;
          if (stableTicks >= 3) break;
        } else {
          stableTicks = 0;
          lastLen = state.lastTextLen;
        }
      } else {
        stableTicks = 0;
        lastLen = state.lastTextLen;
      }
    } else if (!state.stopVisible && state.toastErr.length > 0 && state.count >= prevCount + 1) {
      throw new Error(`发送后酒馆报错: ${state.toastErr.join(' | ')}`);
    }
  }

  if (!seenAiReply) {
    throw new Error(`等待 AI 回复超时 (${Math.round(timeoutMs / 1000)}s)，请运行 status 检查连接或酒馆日志。`);
  }

  const [latest] = await readMessages(cdp, 1);
  return latest;
}

async function startNewChat(cdp) {
  const before = await getStatus(cdp);
  if (before.onWelcomeScreen) {
    throw new Error('当前在欢迎页，无法新开聊天。请先运行 open-recent 或 open-char 打开角色卡。');
  }
  await cdp.eval(`(() => {
    const opt = document.getElementById('option_start_new_chat');
    if (opt) opt.click();
  })()`);
  for (let i = 0; i < 20; i++) {
    await sleep(400);
    await cdp.eval(`(() => {
      const ok = document.querySelector('.popup-button-ok');
      if (ok && getComputedStyle(ok).display !== 'none') ok.click();
    })()`);
    const st = await getStatus(cdp);
    if (st.messageCount === 1 && (before.messageCount !== 1 || i > 2)) break;
  }
  const [first] = await readMessages(cdp, 1);
  return first;
}

async function swipeLastMessage(cdp, direction = 'next', timeoutMs = 180000) {
  const dir = direction === 'prev' ? 'left' : 'right';
  const before = await readMessages(cdp, 1);
  const beforeText = before[0]?.text || '';

  const clicked = await cdp.eval(`((d) => {
    const els = Array.from(document.querySelectorAll('#chat .mes'));
    const last = els[els.length - 1];
    if (!last) return false;
    const btn = last.querySelector(d === 'left' ? '.swipe_left' : '.swipe_right');
    if (!btn) return false;
    btn.click();
    return true;
  })(${JSON.stringify(dir)})`);

  if (!clicked) throw new Error('当前楼层不支持切换开场白 / Swipe。');

  const deadline = Date.now() + timeoutMs;
  let lastLen = -1;
  let stableTicks = 0;
  await sleep(600);

  while (Date.now() < deadline) {
    const state = await cdp.eval(`(() => {
      const els = Array.from(document.querySelectorAll('#chat .mes'));
      const last = els[els.length - 1];
      const stopBtn = document.getElementById('mes_stop');
      const stopVisible = Boolean(stopBtn && getComputedStyle(stopBtn).display !== 'none');
      const text = last?.querySelector('.mes_text')?.textContent?.trim() || '';
      return { stopVisible, len: text.length, changed: text !== ${JSON.stringify(beforeText)} };
    })()`);

    if (!state.stopVisible && state.len > 0) {
      if (state.len === lastLen && (state.changed || stableTicks >= 2)) {
        stableTicks++;
        if (stableTicks >= 3) break;
      } else {
        stableTicks = 0;
        lastLen = state.len;
      }
    } else {
      stableTicks = 0;
      lastLen = state.len;
    }
    await sleep(500);
  }
  const [latest] = await readMessages(cdp, 1);
  return latest;
}

async function stopBrowser(cfg) {
  const ver = await getCdpVersion(cfg.cdpPort);
  if (!ver) {
    console.log('[st-play] 后台无头浏览器未运行。');
    return;
  }
  const cdp = new CdpClient(ver.webSocketDebuggerUrl);
  await cdp.connect();
  try { await cdp.send('Browser.close'); } catch {}
  cdp.close();
  console.log('[st-play] 已关闭后台无头浏览器。');
}

async function runInit(args) {
  const existing = fs.existsSync(CONFIG_PATH) ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) : {};
  const next = {
    url: existing.url || DEFAULT_CONFIG.url,
    username: existing.username || '',
    password: existing.password || '',
    cdpPort: existing.cdpPort || DEFAULT_CONFIG.cdpPort,
    timeoutMs: existing.timeoutMs || DEFAULT_CONFIG.timeoutMs,
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--url' && args[i + 1]) next.url = args[++i].replace(/\/+$/, '');
    else if (args[i] === '--user' && args[i + 1] !== undefined) next.username = args[++i];
    else if (args[i] === '--pass' && args[i + 1] !== undefined) next.password = args[++i];
    else if (args[i] === '--port' && args[i + 1]) next.cdpPort = Number(args[++i]);
    else if (args[i] === '--timeout' && args[i + 1]) next.timeoutMs = Number(args[++i]);
  }
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  console.log(`[st-play] 已写入配置: ${CONFIG_PATH}`);
  console.log(JSON.stringify({ ...next, password: next.password ? '***已设置***' : '(空)' }, null, 2));
}

async function runDoctor(cfg) {
  const browserExe = findBrowserExecutable();
  const cdpVer = await getCdpVersion(cfg.cdpPort);
  let stProbe = { reachable: false, status: null, note: '' };
  try {
    const headers = {};
    if (cfg.username || cfg.password) {
      headers.Authorization = `Basic ${Buffer.from(`${cfg.username}:${cfg.password}`, 'utf8').toString('base64')}`;
    }
    const res = await fetch(cfg.url, { headers, signal: AbortSignal.timeout(3000) });
    stProbe = {
      reachable: true,
      status: res.status,
      note: res.status === 200
        ? 'OK（连接正常）'
        : res.status === 401
          ? '需要 Basic Auth，请运行: node st-play.mjs init --user <账号> --pass <密码>'
          : `返回 HTTP ${res.status}`,
    };
  } catch (err) {
    stProbe = {
      reachable: false,
      status: null,
      note: `无法访问 ${cfg.url}（请确认 SillyTavern 已启动；如在 AI 沙盒内运行请开启 BypassSandbox）: ${err.message}`,
    };
  }

  const report = {
    ok: Boolean(browserExe && stProbe.reachable && stProbe.status === 200),
    nodeVersion: `v${process.versions.node}`,
    platform: os.platform(),
    browserExecutable: browserExe || '(未找到，请通过 ST_BROWSER 指定)',
    configPath: fs.existsSync(CONFIG_PATH) ? CONFIG_PATH : '(未创建，将使用默认 http://127.0.0.1:8000)',
    sillyTavernUrl: cfg.url,
    basicAuthConfigured: Boolean(cfg.username || cfg.password),
    sillyTavernProbe: stProbe,
    headlessBrowserRunning: Boolean(cdpVer),
  };
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exitCode = 1;
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data.trim()));
    process.stdin.on('error', reject);
  });
}

async function main() {
  checkNodeVersion();
  const cfg = loadConfig();
  const [cmd, ...rest] = process.argv.slice(2);

  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    console.log([
      'st-play — 零依赖 SillyTavern 无头命令行游玩与测卡工具 (Node 22+)',
      '',
      '常用命令:',
      '  node st-play.mjs doctor                          一键体检环境（Node/浏览器/酒馆连通性）',
      '  node st-play.mjs init [--url URL] [--user U] [--pass P]  生成/更新配置文件',
      '  node st-play.mjs start                           启动后台无头浏览器并连接酒馆与 API',
      '  node st-play.mjs status                          查看当前角色、楼层、模型与 API 状态',
      '  node st-play.mjs open-recent [关键词]             打开首页「最近的聊天」中最新或匹配项',
      '  node st-play.mjs open-char <角色名关键词>          直接按名称切换并打开指定角色卡',
      '  node st-play.mjs newchat                         在当前角色卡开启全新聊天并读开场白',
      '  node st-play.mjs swipe [next|prev]               切换开场白或重 roll 最新一楼回复',
      '  node st-play.mjs read [N]                        读取最新 N 楼消息（默认 1，含折叠块）',
      '  node st-play.mjs send "回复内容"                  发送回复并等待 AI 完整生成后输出',
      '  node st-play.mjs send --file msg.txt             从文本文件发送（推荐多行长文本）',
      '  node st-play.mjs send --stdin                    从标准输入管道发送',
      '  node st-play.mjs stop                            关闭后台无头浏览器',
    ].join('\n'));
    return;
  }

  if (cmd === 'init') {
    await runInit(rest);
    return;
  }
  if (cmd === 'doctor') {
    await runDoctor(cfg);
    return;
  }
  if (cmd === 'stop') {
    await stopBrowser(cfg);
    return;
  }

  const cdp = await connectToSillyTavern(cfg);
  try {
    if (cmd === 'start') {
      const st = await ensureApiConnected(cdp);
      console.log(JSON.stringify(st, null, 2));
    } else if (cmd === 'status') {
      const st = await getStatus(cdp);
      console.log(JSON.stringify(st, null, 2));
    } else if (cmd === 'open-recent') {
      const kw = rest.join(' ').trim();
      const res = await openRecentChat(cdp, kw);
      await ensureApiConnected(cdp);
      console.log(`[st-play] 已打开最近聊天: ${res.label}`);
      const [latest] = await readMessages(cdp, 1);
      if (latest) console.log('\n' + formatMessage(latest));
    } else if (cmd === 'open-char') {
      const kw = rest.join(' ').trim();
      const res = await openCharacterByName(cdp, kw);
      await ensureApiConnected(cdp);
      console.log(`[st-play] 已切换到角色卡: ${res.name}`);
      const [latest] = await readMessages(cdp, 1);
      if (latest) console.log('\n' + formatMessage(latest));
    } else if (cmd === 'newchat') {
      const first = await startNewChat(cdp);
      console.log(first ? formatMessage(first) : '(已开启新聊天，未读取到开场白)');
    } else if (cmd === 'swipe') {
      const dir = rest[0] || 'next';
      const latest = await swipeLastMessage(cdp, dir, cfg.timeoutMs);
      console.log(latest ? formatMessage(latest) : '(切换完成)');
    } else if (cmd === 'read') {
      const n = Number(rest[0] || 1);
      const msgs = await readMessages(cdp, Number.isFinite(n) ? n : 1);
      if (!msgs.length) {
        console.log('(当前聊天窗口没有消息)');
      } else {
        console.log(msgs.map(formatMessage).join('\n\n'));
      }
    } else if (cmd === 'send') {
      let text = '';
      if (rest[0] === '--file' && rest[1]) {
        text = fs.readFileSync(rest[1], 'utf8').trim();
      } else if (rest[0] === '--stdin') {
        text = await readStdin();
      } else {
        text = rest.join(' ').trim();
      }
      if (!text) throw new Error('请提供要发送的文本内容，例如: node st-play.mjs send "你好"');
      const reply = await sendMessage(cdp, text, cfg.timeoutMs);
      console.log(formatMessage(reply));
    } else {
      throw new Error(`未知子命令: ${cmd}（运行 node st-play.mjs help 查看用法）`);
    }
  } finally {
    cdp.close();
  }
}

main().catch((err) => {
  console.error('[st-play] 错误:', err.message);
  process.exit(1);
});
