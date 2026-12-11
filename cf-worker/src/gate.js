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
    z-index: 9999; display: flex; align-items: center; gap: 8px;
    padding: 5px 12px; border-radius: 999px;
    font: 500 12px/1.3 -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
    background: rgba(24, 24, 27, 0.86); color: #f4f4f5;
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
  #cgh-api-modal {
    position: fixed; inset: 0; z-index: 10000; background: rgba(0,0,0,.5);
    display: none; align-items: center; justify-content: center; padding: 16px;
    font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
  }
  #cgh-api-modal.open { display: flex; }
  #cgh-api-card {
    width: 100%; max-width: 560px; background: #18181b; color: #f4f4f5;
    border: 1px solid #3f3f46; border-radius: 14px; padding: 18px 20px;
  }
  #cgh-api-card pre {
    background: #09090b; padding: 12px; border-radius: 8px; overflow-x: auto;
    font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; margin: 10px 0 0;
  }
</style>
<div id="cgh-bar" title="Colab Ultra GPU 状态">
  <span class="cgh-dot"></span>
  <span id="cgh-txt" class="cgh-txt">检测 Colab GPU...</span>
  <button id="cgh-wake" type="button" style="display:none">唤醒 GPU</button>
  <button id="cgh-api" type="button">API</button>
  <button id="cgh-logout" type="button">退出</button>
</div>
<div id="cgh-api-modal">
  <div id="cgh-api-card">
    <div style="display:flex;justify-content:space-between;align-items:center">
      <strong>OpenAI 兼容 API 接入 (${safeModel})</strong>
      <button id="cgh-api-close" type="button" style="border:0;background:transparent;color:#a1a1aa;font-size:16px;cursor:pointer">✕</button>
    </div>
    <pre id="cgh-api-pre"></pre>
  </div>
</div>
<script>
(() => {
  const bar = document.getElementById("cgh-bar");
  const txt = document.getElementById("cgh-txt");
  const wakeBtn = document.getElementById("cgh-wake");
  const modal = document.getElementById("cgh-api-modal");
  const pre = document.getElementById("cgh-api-pre");
  const IDLE_HINT = ${JSON.stringify(Number(idleMinHint) || 30)};
  const MODEL_ID = ${JSON.stringify(safeModel)};

  function fmtDur(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    return m > 0 ? m + "m" + String(s % 60).padStart(2, "0") + "s" : s + "s";
  }

  async function syncStatus() {
    try {
      const r = await fetch("/api/status", { cache: "no-store" });
      if (!r.ok) return;
      const s = await r.json();
      if (s.authRequired && !s.authed) { location.reload(); return; }
      bar.className = "";
      if (s.state === "online" && s.warm) {
        bar.classList.add("online");
        const gb = s.vramMib ? " " + Math.round(s.vramMib / 1024) + "G" : "";
        const idleM = Math.floor((s.activity?.idleSec || 0) / 60);
        txt.textContent = (s.gpu || "Colab GPU") + gb + " · 空闲 " + idleM + "/" + (s.idleMinHint || IDLE_HINT) + "m";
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

  wakeBtn.onclick = async () => {
    wakeBtn.disabled = true;
    try { await fetch("/api/wake", { method: "POST" }); await syncStatus(); }
    finally { wakeBtn.disabled = false; }
  };
  document.getElementById("cgh-api").onclick = () => {
    pre.textContent = "Base URL: " + location.origin + "/v1\\nModel ID: " + MODEL_ID + "\\n\\nfrom openai import OpenAI\\nclient = OpenAI(base_url=\\"" + location.origin + "/v1\\", api_key=\\"<YOUR_API_KEY>\\")\\nresp = client.chat.completions.create(\\n    model=\\"" + MODEL_ID + "\\",\\n    messages=[{\\"role\\": \\"user\\", \\"content\\": \\"Hello\\"}],\\n    extra_body={\\"reasoning_effort\\": \\"high\\"},\\n)";
    modal.classList.add("open");
  };
  document.getElementById("cgh-api-close").onclick = () => modal.classList.remove("open");
  modal.onclick = (e) => { if (e.target === modal) modal.classList.remove("open"); };
  document.getElementById("cgh-logout").onclick = async () => {
    await fetch("/api/auth/logout", { method: "POST" });
    location.reload();
  };

  syncStatus();
  setInterval(syncStatus, 5000);
})();
</script>`;
}
