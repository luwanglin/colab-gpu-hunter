export function renderLoginGateHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="robots" content="noindex, nofollow, noarchive">
  <title>Private Access</title>
  <style>
    :root {
      --bg: #FAFAF9; --surface: #FFFFFF; --border: #E7E5E4; --border-strong: #D6D3D1;
      --ink: #18181B; --muted: #52525B; --accent: #18181B; --danger: #DC2626;
      --sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Noto Sans SC", sans-serif;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0F0F11; --surface: #1B1B1F; --border: #2A2A30; --border-strong: #3B3B44;
        --ink: #F4F4F5; --muted: #A1A1AA; --accent: #F4F4F5;
      }
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0; height: 100%; background: var(--bg); color: var(--ink);
      font-family: var(--sans); display: flex; align-items: center; justify-content: center; padding: 20px;
    }
    .card {
      width: 100%; max-width: 380px; background: var(--surface);
      border: 1px solid var(--border); border-radius: 18px; padding: 28px 26px;
      box-shadow: 0 14px 40px rgba(0,0,0,.08);
    }
    h1 { margin: 0 0 6px; font-size: 20px; font-weight: 650; }
    p { margin: 0 0 18px; font-size: 13.5px; color: var(--muted); line-height: 1.5; }
    input {
      width: 100%; height: 42px; padding: 0 12px; border-radius: 10px;
      border: 1px solid var(--border-strong); background: var(--bg); color: var(--ink);
      font-size: 15px; outline: none; margin-bottom: 12px;
    }
    input:focus { border-color: #2563EB; }
    button {
      width: 100%; height: 42px; border-radius: 10px; border: 0;
      background: var(--accent); color: var(--bg); font-size: 14.5px; font-weight: 600; cursor: pointer;
    }
    button:hover { opacity: .92; }
    .err { color: var(--danger); font-size: 13px; min-height: 20px; margin-top: 8px; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Private Access</h1>
    <p>私有测试终端 · 请输入访问口令解锁</p>
    <form id="f">
      <input id="p" type="password" placeholder="请输入访问口令" autocomplete="current-password" autofocus required>
      <button type="submit">解锁进入</button>
    </form>
    <div id="err" class="err"></div>
  </div>
  <script>
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
    }
    document.getElementById("f").onsubmit = async (e) => {
      e.preventDefault();
      const err = document.getElementById("err");
      err.textContent = "";
      const passcode = document.getElementById("p").value;
      const r = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { err.textContent = j.error || "验证失败"; return; }
      location.reload();
    };
  </script>
</body>
</html>`;
}

export function renderColabStatusOverlaySnippet({ modelId = "qwen4-35b-a3b", idleMinHint = 30 } = {}) {
  const safeModel = String(modelId).replace(/[<>"'&]/g, "");
  return `
<style id="cgh-overlay-style">
  #cgh-bar {
    position: fixed; top: 10px; right: 14px;
    z-index: 9999; display: flex; align-items: center; gap: 7px;
    padding: 5px 12px; border-radius: 999px;
    font: 500 12px/1.3 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    background: rgba(24, 24, 27, 0.88); color: #f4f4f5;
    border: 1px solid rgba(255, 255, 255, 0.14);
    backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
    box-shadow: 0 4px 18px rgba(0, 0, 0, 0.18);
    max-width: calc(100vw - 140px); white-space: nowrap;
  }
  #cgh-bar .cgh-dot { width: 7px; height: 7px; border-radius: 50%; background: #a1a1aa; flex: 0 0 auto; }
  #cgh-bar.online .cgh-dot { background: #34d399; }
  #cgh-bar.warming .cgh-dot { background: #fbbf24; animation: cgh-pulse 1.2s infinite; }
  @keyframes cgh-pulse { 0%,100% { opacity: 1; } 50% { opacity: .3; } }
  #cgh-bar .cgh-txt { overflow: hidden; text-overflow: ellipsis; }
  #cgh-bar button {
    border: 0; border-radius: 999px; padding: 2px 8px; font-size: 11.5px; font-weight: 600;
    cursor: pointer; background: rgba(255,255,255,0.14); color: #fff;
  }
  #cgh-bar button:hover { background: rgba(255,255,255,0.24); }
  #cgh-bar #cgh-wake { background: #2563eb; }
  #cgh-bar #cgh-wake:hover { background: #1d4ed8; }
  #cgh-bar #cgh-admin { background: rgba(52, 211, 153, 0.22); color: #a7f3d0; }
  #cgh-bar #cgh-admin:hover { background: rgba(52, 211, 153, 0.34); }
  .cgh-modal {
    position: fixed; inset: 0; z-index: 10000; background: rgba(0,0,0,.58);
    display: none; align-items: center; justify-content: center; padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  }
  .cgh-modal.open { display: flex; }
  .cgh-card {
    width: 100%; max-width: 560px; max-height: 88vh; overflow: auto;
    background: #18181b; color: #f4f4f5;
    border: 1px solid #3f3f46; border-radius: 14px; padding: 18px 20px;
    box-shadow: 0 20px 50px rgba(0,0,0,.45);
  }
  .cgh-card.wide { max-width: 860px; }
  .cgh-card pre {
    background: #09090b; padding: 12px; border-radius: 8px; overflow-x: auto;
    font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; margin: 10px 0 0;
  }
  .cgh-tabs { display: flex; gap: 8px; margin: 12px 0 14px; border-bottom: 1px solid #27272a; padding-bottom: 8px; }
  .cgh-tab {
    border: 0; border-radius: 8px; padding: 6px 12px; font-size: 12.5px; font-weight: 600;
    background: transparent; color: #a1a1aa; cursor: pointer;
  }
  .cgh-tab.active { background: #27272a; color: #fff; }
  .cgh-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; margin-bottom: 14px; }
  .cgh-kpi { background: #09090b; border: 1px solid #27272a; border-radius: 10px; padding: 10px 12px; }
  .cgh-kpi .k { font-size: 11px; color: #a1a1aa; }
  .cgh-kpi .v { font-size: 18px; font-weight: 700; margin-top: 3px; color: #fff; }
  .cgh-tbl { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 8px; }
  .cgh-tbl th, .cgh-tbl td {
    text-align: left; padding: 7px 8px; border-bottom: 1px solid #27272a; white-space: nowrap;
  }
  .cgh-tbl th { color: #a1a1aa; font-weight: 600; font-size: 11.5px; }
  .cgh-badge { display: inline-block; padding: 1px 6px; border-radius: 999px; font-size: 11px; font-weight: 600; }
  .cgh-badge.on { background: rgba(16,185,129,.18); color: #6ee7b7; }
  .cgh-badge.off { background: rgba(239,68,68,.18); color: #fca5a5; }
  .cgh-badge.adm { background: rgba(59,130,246,.2); color: #93c5fd; }
  .cgh-form { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; background: #09090b; padding: 12px; border-radius: 10px; border: 1px solid #27272a; margin-bottom: 14px; }
  .cgh-form input[type=text] {
    background: #18181b; border: 1px solid #3f3f46; color: #fff; border-radius: 8px;
    padding: 6px 10px; font-size: 12.5px; outline: none; min-width: 125px; flex: 1;
  }
  .cgh-btn {
    border: 0; border-radius: 8px; padding: 6px 12px; font-size: 12px; font-weight: 600;
    cursor: pointer; background: #2563eb; color: #fff;
  }
  .cgh-btn:hover { background: #1d4ed8; }
  .cgh-btn.sm { padding: 3px 8px; font-size: 11px; background: #27272a; }
  .cgh-btn.sm:hover { background: #3f3f46; }
  .cgh-btn.danger { background: rgba(239,68,68,.22); color: #fca5a5; }
  .cgh-btn.danger:hover { background: rgba(239,68,68,.35); }
  .cgh-secret-box {
    background: rgba(16,185,129,.1); border: 1px solid rgba(16,185,129,.35);
    border-radius: 10px; padding: 10px 12px; margin-bottom: 12px; font-size: 12px; line-height: 1.6;
  }
  .cgh-sec-title { font-size: 12.5px; font-weight: 650; color: #d4d4d8; margin: 14px 0 4px; }
  @media (max-width: 640px) { .cgh-kpis { grid-template-columns: repeat(2, 1fr); } }
</style>
<div id="cgh-bar" title="Colab Ultra GPU 状态">
  <span class="cgh-dot"></span>
  <span id="cgh-txt" class="cgh-txt">检测 Colab GPU...</span>
  <button id="cgh-wake" type="button" style="display:none">唤醒 GPU</button>
  <button id="cgh-admin" type="button" style="display:none">统计</button>
  <button id="cgh-api" type="button">API</button>
  <button id="cgh-logout" type="button">退出</button>
</div>
<div id="cgh-api-modal" class="cgh-modal">
  <div class="cgh-card">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong>OpenAI 兼容 API 接入 (${safeModel})</strong>
      <button id="cgh-api-close" type="button" style="border:0;background:transparent;color:#a1a1aa;font-size:16px;cursor:pointer">✕</button>
    </div>
    <pre id="cgh-api-pre"></pre>
  </div>
</div>
<div id="cgh-admin-modal" class="cgh-modal">
  <div class="cgh-card wide">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong>用量统计与多口令管理 (Cloudflare D1)</strong>
      <div style="display:flex;gap:8px;align-items:center">
        <button id="cgh-admin-refresh" class="cgh-btn sm" type="button">刷新</button>
        <button id="cgh-admin-close" type="button" style="border:0;background:transparent;color:#a1a1aa;font-size:16px;cursor:pointer">✕</button>
      </div>
    </div>
    <div class="cgh-tabs">
      <button class="cgh-tab active" data-tab="usage" type="button">用量统计</button>
      <button class="cgh-tab" data-tab="users" type="button">口令与 API Key 管理</button>
    </div>
    <div id="cgh-tab-usage">加载中...</div>
    <div id="cgh-tab-users" style="display:none">
      <form id="cgh-user-form" class="cgh-form">
        <input id="cgh-u-id" type="text" placeholder="账号 ID (如 alice)" required>
        <input id="cgh-u-label" type="text" placeholder="显示名称 (可选)">
        <input id="cgh-u-pass" type="text" placeholder="自定义口令 (留空随机)">
        <label style="font-size:12px;color:#d4d4d8;display:flex;align-items:center;gap:4px">
          <input id="cgh-u-apikey" type="checkbox" checked> 生成 API Key
        </label>
        <button class="cgh-btn" type="submit">创建账号</button>
      </form>
      <div id="cgh-u-secret" style="display:none" class="cgh-secret-box"></div>
      <div id="cgh-u-err" style="color:#fca5a5;font-size:12px;margin-bottom:8px"></div>
      <div id="cgh-users-list">加载中...</div>
    </div>
  </div>
</div>
<script>
(() => {
  const bar = document.getElementById("cgh-bar");
  const txt = document.getElementById("cgh-txt");
  const wakeBtn = document.getElementById("cgh-wake");
  const adminBtn = document.getElementById("cgh-admin");
  const apiModal = document.getElementById("cgh-api-modal");
  const adminModal = document.getElementById("cgh-admin-modal");
  const pre = document.getElementById("cgh-api-pre");
  const IDLE_HINT = ${JSON.stringify(Number(idleMinHint) || 30)};
  const MODEL_ID = ${JSON.stringify(safeModel)};
  let activeTab = "usage";

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;","\\"":"&quot;","'":"&#39;"}[c]));
  }
  function fmtNum(n) { return Number(n || 0).toLocaleString("en-US"); }
  function fmtDur(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    return m > 0 ? m + "m" + String(s % 60).padStart(2, "0") + "s" : s + "s";
  }
  function fmtTs(ts) {
    if (!ts) return "-";
    const d = new Date(Number(ts) * 1000);
    const p = (n) => String(n).padStart(2, "0");
    return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  async function syncStatus() {
    try {
      const r = await fetch("/api/status", { cache: "no-store" });
      if (!r.ok) return;
      const s = await r.json();
      if (s.authRequired && !s.authed) {
        if ("serviceWorker" in navigator) {
          try {
            const regs = await navigator.serviceWorker.getRegistrations();
            await Promise.all(regs.map((reg) => reg.unregister()));
          } catch {}
        }
        if ("caches" in window) {
          try {
            const ks = await caches.keys();
            await Promise.all(ks.map((k) => caches.delete(k)));
          } catch {}
        }
        if (!sessionStorage.getItem("cgh_reauth_once")) {
          sessionStorage.setItem("cgh_reauth_once", "1");
          location.replace("/?_reauth=" + Date.now());
        }
        return;
      }
      sessionStorage.removeItem("cgh_reauth_once");
      adminBtn.style.display = s.user?.role === "admin" ? "inline-block" : "none";
      bar.className = "";
      if (s.state === "online" && s.warm) {
        bar.classList.add("online");
        const gb = s.vramMib ? " " + Math.round(s.vramMib / 1024) + "G" : "";
        const eng = s.engine ? (s.engine === "sglang" ? "SGLang · " : s.engine === "vllm" ? "vLLM · " : s.engine + " · ") : "";
        const idleM = Math.floor((s.activity?.idleSec || 0) / 60);
        txt.textContent = eng + (s.gpu || "Colab GPU") + gb + " · 空闲 " + idleM + "/" + (s.idleMinHint || IDLE_HINT) + "m";
        wakeBtn.style.display = "none";
      } else if (s.state === "waking" || s.state === "bootstrapping") {
        bar.classList.add("warming");
        const el = s.bootElapsedSec ? " (" + fmtDur(s.bootElapsedSec) + ")" : "";
        txt.textContent = (s.stage || "正在唤醒加载 Qwen4-FP8...") + el;
        wakeBtn.style.display = "none";
      } else {
        txt.textContent = "0-CU 休眠待机";
        wakeBtn.style.display = "inline-block";
      }
    } catch {}
  }

  async function loadAdminData() {
    const usageEl = document.getElementById("cgh-tab-usage");
    const usersEl = document.getElementById("cgh-users-list");
    try {
      const r = await fetch("/api/admin/usage?days=14", { cache: "no-store" });
      const d = await r.json();
      if (!r.ok || !d.ok) {
        usageEl.textContent = d.error || "加载失败";
        return;
      }
      const t = d.totals || {};
      const userRows = (d.byUser || []).map((u) => \`
        <tr>
          <td><strong>\${esc(u.id)}</strong> <span style="color:#a1a1aa">\${esc(u.label !== u.id ? u.label : "")}</span>
            \${u.role === "admin" ? '<span class="cgh-badge adm">admin</span>' : ""}
            \${u.enabled ? "" : '<span class="cgh-badge off">停用</span>'}
          </td>
          <td>\${fmtNum(u.todayRequests)} / \${fmtNum(u.todayTokens)}</td>
          <td>\${fmtNum(u.requests)} <span style="color:#a1a1aa">(W:\${fmtNum(u.webRequests)} A:\${fmtNum(u.apiRequests)})</span></td>
          <td>\${fmtNum(u.promptTokens)} / \${fmtNum(u.completionTokens)}</td>
          <td>\${fmtNum(u.reasoningTokens)}</td>
          <td><strong>\${fmtNum(u.totalTokens)}</strong></td>
          <td>\${fmtNum(u.wakeCount)}</td>
          <td style="color:#a1a1aa">\${fmtTs(u.lastReqAt)}</td>
        </tr>\`).join("");

      const recentRows = (d.recent || []).slice(0, 15).map((ev) => \`
        <tr>
          <td style="color:#a1a1aa">\${fmtTs(ev.ts)}</td>
          <td><strong>\${esc(ev.userId)}</strong></td>
          <td>\${esc(ev.channel)}</td>
          <td>\${esc(ev.endpoint)}</td>
          <td>\${fmtNum(ev.promptTokens)} → \${fmtNum(ev.completionTokens)} (\${fmtNum(ev.reasoningTokens)}思)</td>
          <td>\${ev.decodeTps ? ev.decodeTps + " tk/s" : "-"}</td>
        </tr>\`).join("");

      usageEl.innerHTML = \`
        <div class="cgh-kpis">
          <div class="cgh-kpi"><div class="k">总请求数</div><div class="v">\${fmtNum(t.requests)}</div></div>
          <div class="cgh-kpi"><div class="k">今日请求 (\${esc(d.today)})</div><div class="v">\${fmtNum(t.todayRequests)}</div></div>
          <div class="cgh-kpi"><div class="k">累计 Tokens</div><div class="v">\${fmtNum(t.totalTokens)}</div></div>
          <div class="cgh-kpi"><div class="k">思考 Tokens / 唤醒</div><div class="v">\${fmtNum(t.reasoningTokens)} / \${fmtNum(t.wakes)}</div></div>
        </div>
        <div class="cgh-sec-title">按账号汇总</div>
        <div style="overflow-x:auto">
          <table class="cgh-tbl">
            <thead><tr><th>账号</th><th>今日(次/Tok)</th><th>总请求(Web/API)</th><th>输入/输出</th><th>思考</th><th>总 Tokens</th><th>唤醒</th><th>最近活跃</th></tr></thead>
            <tbody>\${userRows || '<tr><td colspan="8" style="color:#a1a1aa">暂无记录</td></tr>'}</tbody>
          </table>
        </div>
        <div class="cgh-sec-title">最近请求明细</div>
        <div style="overflow-x:auto">
          <table class="cgh-tbl">
            <thead><tr><th>时间</th><th>账号</th><th>渠道</th><th>接口</th><th>Tokens (入→出)</th><th>Decode 速度</th></tr></thead>
            <tbody>\${recentRows || '<tr><td colspan="6" style="color:#a1a1aa">暂无记录</td></tr>'}</tbody>
          </table>
        </div>\`;

      const mgmtRows = (d.byUser || []).filter((u) => u.id === "admin" || u.passcodeHint || u.apiKeyHint || u.createdAt).map((u) => \`
        <tr>
          <td><strong>\${esc(u.id)}</strong> \${u.role === "admin" ? '<span class="cgh-badge adm">admin</span>' : ""}</td>
          <td>\${esc(u.label)}</td>
          <td><code>\${esc(u.passcodeHint || "-")}</code></td>
          <td><code>\${esc(u.apiKeyHint || "-")}</code></td>
          <td>\${u.enabled ? '<span class="cgh-badge on">启用</span>' : '<span class="cgh-badge off">停用</span>'}</td>
          <td>
            \${u.isRoot ? '<span style="color:#71717a">主账号</span>' : \`
              <button class="cgh-btn sm" data-act="toggle" data-id="\${esc(u.id)}" data-en="\${u.enabled ? "0" : "1"}">\${u.enabled ? "停用" : "启用"}</button>
              <button class="cgh-btn sm" data-act="rotpass" data-id="\${esc(u.id)}">重置口令</button>
              <button class="cgh-btn sm" data-act="rotkey" data-id="\${esc(u.id)}">重置Key</button>
              <button class="cgh-btn sm danger" data-act="del" data-id="\${esc(u.id)}">删除</button>
            \`}
          </td>
        </tr>\`).join("");

      usersEl.innerHTML = \`
        <div style="overflow-x:auto">
          <table class="cgh-tbl">
            <thead><tr><th>ID</th><th>名称</th><th>口令掩码</th><th>API Key 掩码</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>\${mgmtRows}</tbody>
          </table>
        </div>\`;
    } catch (e) {
      usageEl.textContent = "加载异常: " + String(e);
    }
  }

  function showSecretBox(title, id, passcode, apiKey) {
    const box = document.getElementById("cgh-u-secret");
    const lines = [
      "<strong>" + esc(title) + " (" + esc(id) + ") — 仅展示一次，请及时复制保存：</strong>",
      passcode ? "网页口令: <code>" + esc(passcode) + "</code>" : "",
      apiKey ? "API Key: <code>" + esc(apiKey) + "</code>" : "",
      "访问地址: <code>" + esc(location.origin) + "/</code>",
    ].filter(Boolean);
    box.innerHTML = lines.join("<br>");
    box.style.display = "block";
  }

  document.getElementById("cgh-user-form").onsubmit = async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("cgh-u-err");
    errEl.textContent = "";
    const id = document.getElementById("cgh-u-id").value.trim();
    const label = document.getElementById("cgh-u-label").value.trim();
    const passcode = document.getElementById("cgh-u-pass").value.trim();
    const createApiKey = document.getElementById("cgh-u-apikey").checked;
    const r = await fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, label: label || id, passcode: passcode || undefined, createApiKey }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.ok) { errEl.textContent = j.error || "创建失败"; return; }
    document.getElementById("cgh-u-id").value = "";
    document.getElementById("cgh-u-label").value = "";
    document.getElementById("cgh-u-pass").value = "";
    showSecretBox("账号创建成功", j.user?.id || id, j.passcode, j.apiKey);
    await loadAdminData();
  };

  document.getElementById("cgh-users-list").onclick = async (e) => {
    const btn = e.target.closest("button[data-act]");
    if (!btn) return;
    const act = btn.dataset.act;
    const id = btn.dataset.id;
    const errEl = document.getElementById("cgh-u-err");
    errEl.textContent = "";
    if (act === "toggle") {
      const r = await fetch("/api/admin/users/" + encodeURIComponent(id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: btn.dataset.en === "1" }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) errEl.textContent = j.error || "操作失败";
      await loadAdminData();
    } else if (act === "rotpass" || act === "rotkey") {
      const body = act === "rotpass" ? { rotatePasscode: true } : { rotateApiKey: true };
      const r = await fetch("/api/admin/users/" + encodeURIComponent(id), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { errEl.textContent = j.error || "重置失败"; return; }
      showSecretBox(act === "rotpass" ? "口令已重置" : "API Key 已重置", id, j.passcode, j.apiKey);
      await loadAdminData();
    } else if (act === "del") {
      if (!confirm("确认删除账号 " + id + "？（历史用量统计仍会保留）")) return;
      const r = await fetch("/api/admin/users/" + encodeURIComponent(id), { method: "DELETE" });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) errEl.textContent = j.error || "删除失败";
      await loadAdminData();
    }
  };

  document.querySelectorAll(".cgh-tab").forEach((tb) => {
    tb.onclick = () => {
      activeTab = tb.dataset.tab;
      document.querySelectorAll(".cgh-tab").forEach((x) => x.classList.toggle("active", x === tb));
      document.getElementById("cgh-tab-usage").style.display = activeTab === "usage" ? "block" : "none";
      document.getElementById("cgh-tab-users").style.display = activeTab === "users" ? "block" : "none";
    };
  });

  wakeBtn.onclick = async () => {
    wakeBtn.disabled = true;
    try { await fetch("/api/wake", { method: "POST" }); await syncStatus(); }
    finally { wakeBtn.disabled = false; }
  };
  adminBtn.onclick = async () => {
    adminModal.classList.add("open");
    await loadAdminData();
  };
  document.getElementById("cgh-admin-refresh").onclick = () => loadAdminData();
  document.getElementById("cgh-admin-close").onclick = () => adminModal.classList.remove("open");
  adminModal.onclick = (e) => { if (e.target === adminModal) adminModal.classList.remove("open"); };

  document.getElementById("cgh-api").onclick = () => {
    pre.textContent = "Base URL: " + location.origin + "/v1\\nModel ID: " + MODEL_ID + "\\n\\nfrom openai import OpenAI\\nclient = OpenAI(base_url=\\"" + location.origin + "/v1\\", api_key=\\"<YOUR_API_KEY>\\")\\nresp = client.chat.completions.create(\\n    model=\\"" + MODEL_ID + "\\",\\n    messages=[{\\"role\\": \\"user\\", \\"content\\": \\"Hello\\"}],\\n    extra_body={\\"reasoning_effort\\": \\"high\\"},\\n)";
    apiModal.classList.add("open");
  };
  document.getElementById("cgh-api-close").onclick = () => apiModal.classList.remove("open");
  apiModal.onclick = (e) => { if (e.target === apiModal) apiModal.classList.remove("open"); };
  document.getElementById("cgh-logout").onclick = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    location.reload();
  };

  syncStatus();
  setInterval(syncStatus, 5000);
})();
</script>`;
}
