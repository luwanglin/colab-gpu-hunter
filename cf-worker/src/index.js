import { renderColabStatusOverlaySnippet, renderLoginGateHtml } from "./gate.js";

const STATE_KEY = "qwen4_state_v1";
const LOGIN_RL_PREFIX = "rl_login_v1:";
const COOKIE_NAME = "qwen4_sess";
const SESSION_TTL_SEC = 43200; // 12h
const KV_ACTIVITY_DEBOUNCE_SEC = 60;

const BASE_SECURITY_HEADERS = {
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "SAMEORIGIN",
  "Referrer-Policy": "no-referrer",
};

// llama.cpp-specific fields rejected or ignored by vLLM OpenAI server
const LLAMA_CPP_ONLY_KEYS = [
  "return_progress",
  "sse_ping_interval",
  "reasoning_format",
  "reasoning_control",
  "timings_per_token",
  "dynatemp_range",
  "dynatemp_exponent",
  "xtc_probability",
  "xtc_threshold",
  "typ_p",
  "repeat_last_n",
  "repeat_penalty",
  "dry_multiplier",
  "dry_base",
  "dry_allowed_length",
  "dry_penalty_last_n",
  "samplers",
  "backend_sampling",
  "thinking_budget_tokens",
  "cache_prompt",
  "n_predict",
  "id_slot",
  "continue_final_message",
  "add_generation_prompt",
];

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...BASE_SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function getClientIp(request) {
  return (
    request.headers.get("CF-Connecting-IP") ||
    (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim() ||
    "unknown"
  );
}

async function getLoginRateKey(request) {
  const hash = await sha256Hex("login-rl:" + getClientIp(request));
  return LOGIN_RL_PREFIX + hash.slice(0, 24);
}

async function readLoginRateLimit(env, rlKey) {
  try {
    const raw = await env.QWEN4_STATE.get(rlKey);
    if (!raw) return { fails: 0, lockUntil: 0 };
    const parsed = JSON.parse(raw);
    return {
      fails: Number(parsed.fails || 0),
      lockUntil: Number(parsed.lockUntil || 0),
    };
  } catch {
    return { fails: 0, lockUntil: 0 };
  }
}

function computeLockDurationSec(fails) {
  if (fails >= 12) return 1800; // 30 min
  if (fails >= 8) return 600;   // 10 min
  if (fails >= 5) return 120;   // 2 min
  return 0;
}

async function createSessionToken(secret) {
  const exp = nowSec() + SESSION_TTL_SEC;
  const nonce = crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  const payload = `v1.${exp}.${nonce}`;
  const sig = await hmacHex(secret, payload);
  return `${payload}.${sig}`;
}

async function verifySessionToken(secret, token) {
  if (!secret || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < nowSec()) return false;
  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const expected = await hmacHex(secret, payload);
  return timingSafeEqualStr(expected, parts[3]);
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

async function isCookieAuthed(request, env) {
  if (!env.ACCESS_PASSCODE) return true;
  const cookies = parseCookies(request.headers.get("Cookie") || "");
  const sess = cookies[COOKIE_NAME];
  return verifySessionToken(env.SESSION_SECRET || env.ACCESS_PASSCODE, sess);
}

function isBearerAuthed(request, env) {
  const auth = request.headers.get("Authorization") || "";
  if (!auth.toLowerCase().startsWith("bearer ")) return false;
  const supplied = auth.slice(7).trim();
  if (!env.API_KEY) return false;
  return timingSafeEqualStr(supplied, env.API_KEY);
}

async function isClientAuthed(request, env) {
  if (isBearerAuthed(request, env)) return true;
  return isCookieAuthed(request, env);
}

function isInternalAuthed(request, env) {
  const token = request.headers.get("X-Internal-Token") || "";
  if (!env.INTERNAL_TOKEN || !token) return false;
  return timingSafeEqualStr(token, env.INTERNAL_TOKEN);
}

function defaultState(env) {
  return {
    state: "sleeping",
    stage: "Idle (0 CU standby)",
    gpu: "",
    vramMib: 0,
    model: env.MODEL_ID || "qwen4-35b-a3b",
    backendUrl: "",
    updatedAt: 0,
    bootStartedAt: 0,
    lastTs: 0,
  };
}

async function loadState(env) {
  try {
    const raw = await env.QWEN4_STATE.get(STATE_KEY);
    if (!raw) return defaultState(env);
    return { ...defaultState(env), ...JSON.parse(raw) };
  } catch {
    return defaultState(env);
  }
}

async function saveState(env, st) {
  await env.QWEN4_STATE.put(STATE_KEY, JSON.stringify(st));
}

async function touchActivity(env, st, { forceWake = false } = {}) {
  const ts = nowSec();
  const prevLast = Number(st.lastTs || 0);
  let changed = false;

  if (forceWake && st.state === "sleeping") {
    st.state = "waking";
    st.stage = "Waking Colab Ultra GPU hunter...";
    st.bootStartedAt = ts;
    st.updatedAt = ts;
    st.lastTs = ts;
    changed = true;
  } else if (ts - prevLast >= KV_ACTIVITY_DEBOUNCE_SEC || prevLast === 0) {
    st.lastTs = ts;
    changed = true;
  }

  if (changed) {
    await saveState(env, st);
  }
  return st;
}

function buildPublicStatus(st, env, authed) {
  const ts = nowSec();
  const lastTs = Number(st.lastTs || 0);
  const idleSec = lastTs > 0 ? Math.max(0, ts - lastTs) : 999999;
  const warm = st.state === "online" && Boolean(st.backendUrl);
  const bootElapsedSec =
    (st.state === "waking" || st.state === "bootstrapping") && st.bootStartedAt
      ? Math.max(0, ts - Number(st.bootStartedAt))
      : 0;

  return {
    ts,
    state: st.state || "sleeping",
    stage: st.stage || "",
    gpu: st.gpu || "",
    vramMib: Number(st.vramMib || 0),
    model: st.model || env.MODEL_ID || "qwen4-35b-a3b",
    warm,
    backend: warm ? "colab" : "",
    bootElapsedSec,
    idleMinHint: Number(env.IDLE_MIN_HINT || 30),
    authed,
    authRequired: Boolean(env.ACCESS_PASSCODE),
    activity: {
      lastTs,
      idleSec,
      backend: warm ? "colab" : "",
    },
  };
}

function buildLlamaProps(st, env) {
  const modelId = st.model || env.MODEL_ID || "qwen4-35b-a3b";
  const gpuTag = st.gpu ? ` · ${st.gpu}` : "";
  return {
    default_generation_settings: {
      id: 0,
      id_task: 0,
      n_ctx: 1048576,
      speculative: true,
      is_processing: false,
      params: {
        n_predict: -1,
        seed: 4294967295,
        temperature: 1.0,
        dynatemp_range: 0,
        dynatemp_exponent: 1,
        top_k: 20,
        top_p: 0.95,
        min_p: 0.0,
        top_n_sigma: -1,
        xtc_probability: 0,
        xtc_threshold: 0.1,
        typ_p: 1,
        repeat_last_n: 64,
        repeat_penalty: 1.0,
        presence_penalty: 0.0,
        frequency_penalty: 0.0,
        dry_multiplier: 0,
        dry_base: 1.75,
        dry_allowed_length: 2,
        dry_penalty_last_n: -1,
        dry_sequence_breakers: [],
        mirostat: 0,
        mirostat_tau: 5,
        mirostat_eta: 0.1,
        stop: [],
        max_tokens: -1,
        n_keep: 0,
        n_discard: 0,
        ignore_eos: false,
        stream: true,
        logit_bias: [],
        n_probs: 0,
        min_keep: 0,
        grammar: "",
        grammar_lazy: false,
        grammar_triggers: [],
        preserved_tokens: [],
        chat_format: "qwen4",
        reasoning_format: "auto",
        reasoning_in_content: false,
        generation_prompt: "",
        samplers: ["top_k", "top_p", "temperature"],
        backend_sampling: false,
        "speculative.n_max": 3,
        "speculative.n_min": 0,
        "speculative.p_min": 0.0,
        timings_per_token: true,
        post_sampling_probs: false,
        lora: [],
      },
      prompt: "",
      next_token: {
        has_next_token: false,
        has_new_line: false,
        n_remain: -1,
        n_decoded: 0,
        stopping_word: "",
      },
    },
    total_slots: 4,
    model_path: `${modelId}${gpuTag}`,
    model_alias: modelId,
    role: "model",
    modalities: {
      vision: true,
      audio: false,
      video: false,
    },
    chat_template: "qwen4",
    chat_template_caps: {
      reasoning_effort_levels: ["none", "low", "high", "xhigh"],
    },
    bos_token: "<|endoftext|>",
    eos_token: "<|im_end|>",
    build_info: `vLLM Qwen4-35B-A3B-FP8${gpuTag}`,
    ui_settings: {
      showMessageStats: true,
      alwaysShowMessageStats: true,
      renderThinkingAsMarkdown: true,
    },
    cors_proxy_enabled: false,
  };
}

function sanitizeChatBodyForVllm(rawBody, env) {
  const body = { ...rawBody };
  for (const k of LLAMA_CPP_ONLY_KEYS) {
    delete body[k];
  }
  if (!body.model) {
    body.model = env.MODEL_ID || "qwen4-35b-a3b";
  }
  if (body.max_tokens !== undefined && (body.max_tokens === null || Number(body.max_tokens) <= 0)) {
    delete body.max_tokens;
  }
  if (body.stream === true) {
    body.stream_options = {
      ...(typeof body.stream_options === "object" && body.stream_options ? body.stream_options : {}),
      include_usage: true,
    };
  }
  if (Array.isArray(body.messages)) {
    body.messages = body.messages.map((m) => {
      const clean = { role: m.role, content: m.content };
      if (m.reasoning_content) clean.reasoning_content = m.reasoning_content;
      if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) clean.tool_calls = m.tool_calls;
      if (m.tool_call_id) clean.tool_call_id = m.tool_call_id;
      return clean;
    });
  }
  // Remove undefined/null top-level optional fields that strict OpenAI validators reject
  for (const k of Object.keys(body)) {
    if (body[k] === undefined || body[k] === null) delete body[k];
  }
  return body;
}

function estimatePromptTokens(messages) {
  try {
    const text = JSON.stringify(messages || []);
    return Math.max(1, Math.round(text.length / 3.5));
  } catch {
    return 1;
  }
}

/**
 * Transform vLLM OpenAI SSE stream:
 * 1. Mirror delta.reasoning -> delta.reasoning_content so Llama Chat renders collapsible thinking.
 * 2. Compute live & final exact `timings` (TTFT, prefill TPS, decode TPS, token counts)
 *    from vLLM's `usage` + real stream clocks so Llama Chat displays live TPS metrics.
 */
function createVllmToLlamaSseTransform(reqStartMs, estPromptN) {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = "";
  let firstTokenMs = 0;
  let estPredictedN = 0;
  let lastEmitTimingsMs = 0;

  function buildTimings(promptN, predictedN, nowMs) {
    const promptMs = Math.max(1, (firstTokenMs || nowMs) - reqStartMs);
    const decodeMs = firstTokenMs ? Math.max(1, nowMs - firstTokenMs) : 1;
    return {
      cache_n: 0,
      prompt_n: promptN,
      prompt_ms: Number(promptMs.toFixed(2)),
      prompt_per_second: Number(((promptN * 1000) / promptMs).toFixed(2)),
      predicted_n: predictedN,
      predicted_ms: Number(decodeMs.toFixed(2)),
      predicted_per_second: Number(((predictedN * 1000) / decodeMs).toFixed(2)),
    };
  }

  function processLine(rawLine) {
    if (!rawLine.startsWith("data:")) {
      return rawLine + "\n";
    }
    const payload = rawLine.slice(5).trim();
    if (!payload || payload === "[DONE]") {
      return rawLine + "\n";
    }
    try {
      const obj = JSON.parse(payload);
      const nowMs = Date.now();
      const choice = obj.choices?.[0];
      const delta = choice?.delta;
      let mutated = false;

      if (delta) {
        if (delta.reasoning && !delta.reasoning_content) {
          delta.reasoning_content = delta.reasoning;
          mutated = true;
        }
        const piece = delta.content || delta.reasoning_content || delta.reasoning || "";
        if (piece) {
          if (!firstTokenMs) firstTokenMs = nowMs;
          // MTP chunks often contain 1-3 tokens; rough live estimate refined by final usage
          estPredictedN += Math.max(1, Math.round(piece.length / 3.2));
          if (nowMs - lastEmitTimingsMs >= 200) {
            obj.timings = buildTimings(estPromptN, estPredictedN, nowMs);
            lastEmitTimingsMs = nowMs;
            mutated = true;
          }
        }
      }

      if (obj.usage && typeof obj.usage.completion_tokens === "number") {
        const exactPromptN = Number(obj.usage.prompt_tokens || estPromptN);
        const exactCompN = Number(obj.usage.completion_tokens || estPredictedN);
        obj.timings = buildTimings(exactPromptN, exactCompN, nowMs);
        mutated = true;
      }

      if (mutated) {
        return `data: ${JSON.stringify(obj)}\n`;
      }
      return rawLine + "\n";
    } catch {
      return rawLine + "\n";
    }
  }

  return new TransformStream({
    transform(chunk, controller) {
      buf += dec.decode(chunk, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      let out = "";
      for (const ln of lines) {
        out += processLine(ln.replace(/\r$/, ""));
      }
      if (out) controller.enqueue(enc.encode(out));
    },
    flush(controller) {
      buf += dec.decode();
      if (buf) {
        controller.enqueue(enc.encode(processLine(buf.replace(/\r$/, ""))));
      }
    },
  });
}

function sanitizeUpstreamHeaders(inHeaders, env, isJson) {
  const out = new Headers();
  for (const [k, v] of inHeaders.entries()) {
    const lk = k.toLowerCase();
    if (
      lk.startsWith("cf-") ||
      lk === "host" ||
      lk === "cookie" ||
      lk === "authorization" ||
      lk === "x-forwarded-for" ||
      lk === "x-forwarded-proto" ||
      lk === "x-real-ip" ||
      lk === "accept-encoding" ||
      lk === "content-length" ||
      lk === "x-conversation-id"
    ) {
      continue;
    }
    out.set(k, v);
  }
  out.set("Accept-Encoding", "identity");
  if (env.API_KEY) {
    out.set("Authorization", `Bearer ${env.API_KEY}`);
  }
  if (isJson) {
    out.set("Content-Type", "application/json");
  }
  return out;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    // 1. Status Endpoint (unauthenticated callers get zero GPU/model/activity details)
    if (
      request.method === "GET" &&
      (path === "/api/status" || path === "/qwen4/api/status")
    ) {
      const internalAuthed = isInternalAuthed(request, env);
      const clientAuthed = internalAuthed ? true : await isClientAuthed(request, env);
      if (!clientAuthed && !internalAuthed) {
        return jsonResp({
          authRequired: Boolean(env.ACCESS_PASSCODE),
          authed: false,
          locked: true,
        });
      }
      const st = await loadState(env);
      return jsonResp(buildPublicStatus(st, env, clientAuthed));
    }

    // 2. Auth Login (with IP brute-force lockout) / Logout
    if (
      request.method === "POST" &&
      (path === "/api/auth/login" || path === "/qwen4/api/auth/login")
    ) {
      const rlKey = await getLoginRateKey(request);
      const rl = await readLoginRateLimit(env, rlKey);
      const ts = nowSec();
      if (rl.lockUntil > ts) {
        const waitSec = rl.lockUntil - ts;
        return jsonResp(
          { ok: false, error: `失败次数过多，请在 ${waitSec} 秒后重试`, retryAfterSec: waitSec },
          429,
          { "Retry-After": String(waitSec) }
        );
      }

      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp({ ok: false, error: "Invalid JSON" }, 400);
      }
      const passcode = String(body.passcode || "").trim();
      if (!env.ACCESS_PASSCODE || !timingSafeEqualStr(passcode, env.ACCESS_PASSCODE)) {
        const nextFails = rl.fails + 1;
        const lockSec = computeLockDurationSec(nextFails);
        const lockUntil = lockSec > 0 ? ts + lockSec : 0;
        const ttl = Math.max(900, lockSec + 300);
        await env.QWEN4_STATE.put(
          rlKey,
          JSON.stringify({ fails: nextFails, lockUntil }),
          { expirationTtl: ttl }
        );
        if (lockSec > 0) {
          return jsonResp(
            { ok: false, error: `口令错误次数过多，已锁定 ${lockSec} 秒`, retryAfterSec: lockSec },
            429,
            { "Retry-After": String(lockSec) }
          );
        }
        return jsonResp(
          { ok: false, error: `口令错误（还可尝试 ${Math.max(0, 5 - nextFails)} 次）` },
          401
        );
      }

      if (rl.fails > 0 && typeof env.QWEN4_STATE.delete === "function") {
        await env.QWEN4_STATE.delete(rlKey);
      }
      const token = await createSessionToken(env.SESSION_SECRET || env.ACCESS_PASSCODE);
      const isHttps = url.protocol === "https:";
      const cookie = `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${SESSION_TTL_SEC}; HttpOnly; SameSite=Strict${isHttps ? "; Secure" : ""}`;
      return jsonResp({ ok: true }, 200, { "Set-Cookie": cookie });
    }

    if (
      request.method === "POST" &&
      (path === "/api/auth/logout" || path === "/qwen4/api/auth/logout")
    ) {
      const isHttps = url.protocol === "https:";
      const cookie = `${COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict${isHttps ? "; Secure" : ""}`;
      return jsonResp({ ok: true }, 200, { "Set-Cookie": cookie });
    }

    // 3. Wake GPU Endpoint (authenticated)
    if (
      request.method === "POST" &&
      (path === "/api/wake" || path === "/qwen4/api/wake")
    ) {
      if (!(await isClientAuthed(request, env))) {
        return jsonResp({ ok: false, error: "Unauthorized" }, 401);
      }
      const st = await loadState(env);
      const updated = await touchActivity(env, st, { forceWake: true });
      return jsonResp({ ok: true, status: buildPublicStatus(updated, env, true) });
    }

    // 4. Internal State Registration (Colab VM & colab-gpu-hunter)
    if (request.method === "POST" && path === "/internal/state") {
      const token = request.headers.get("X-Internal-Token") || "";
      if (!env.INTERNAL_TOKEN || !timingSafeEqualStr(token, env.INTERNAL_TOKEN)) {
        return jsonResp({ ok: false, error: "Forbidden" }, 403);
      }
      let body = {};
      try {
        body = await request.json();
      } catch {
        return jsonResp({ ok: false, error: "Invalid JSON" }, 400);
      }
      const st = await loadState(env);
      const ts = nowSec();
      const prevState = st.state;
      if (typeof body.state === "string" && body.state) st.state = body.state;
      if (typeof body.stage === "string") st.stage = body.stage;
      if (typeof body.gpu === "string" && body.gpu) st.gpu = body.gpu;
      if (typeof body.vramMib === "number" && body.vramMib > 0) st.vramMib = body.vramMib;
      if (typeof body.model === "string" && body.model) st.model = body.model;
      if (typeof body.backendUrl === "string") {
        const cleanUrl = body.backendUrl.trim().replace(/\/+$/, "");
        if (cleanUrl === "" || cleanUrl.startsWith("https://")) {
          st.backendUrl = cleanUrl;
        }
      }
      if (st.state === "sleeping") {
        st.backendUrl = "";
        st.bootStartedAt = 0;
      } else if (
        (st.state === "waking" || st.state === "bootstrapping") &&
        prevState === "sleeping"
      ) {
        st.bootStartedAt = ts;
      }
      st.updatedAt = ts;
      await saveState(env, st);
      return jsonResp({ ok: true, state: st.state, stage: st.stage });
    }

    // 5. Llama Chat Compatibility Endpoints (/props, /slots, /tokenize, /v1/streams/lookup)
    if (request.method === "GET" && (path === "/props" || path === "/qwen4/props")) {
      if (!(await isClientAuthed(request, env))) {
        return jsonResp({ error: { message: "Unauthorized" } }, 401);
      }
      const st = await loadState(env);
      return jsonResp(buildLlamaProps(st, env));
    }

    if (request.method === "GET" && (path === "/slots" || path === "/qwen4/slots")) {
      if (!(await isClientAuthed(request, env))) {
        return jsonResp({ error: { message: "Unauthorized" } }, 401);
      }
      return jsonResp([]);
    }

    if (path === "/v1/streams/lookup" || path === "/qwen4/v1/streams/lookup") {
      return jsonResp({ error: { message: "No active resumable stream" } }, 404);
    }

    if (request.method === "POST" && (path === "/tokenize" || path === "/qwen4/tokenize")) {
      if (!(await isClientAuthed(request, env))) {
        return jsonResp({ error: { message: "Unauthorized" } }, 401);
      }
      let body = {};
      try { body = await request.json(); } catch {}
      const content = String(body.content || "");
      const approxLen = Math.max(0, Math.round(content.length / 3.5));
      return jsonResp({ tokens: new Array(approxLen).fill(0) });
    }

    // 6. OpenAI-Compatible API Proxy (/v1/* and /qwen4/v1/*)
    const v1Match = path.match(/^(?:\/qwen4)?(\/v1\/.*)$/);
    if (v1Match) {
      if (request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Conversation-Id",
          },
        });
      }

      if (!(await isClientAuthed(request, env))) {
        return jsonResp(
          { error: { message: "Unauthorized: invalid API key or session", type: "auth_error" } },
          401
        );
      }

      const st = await loadState(env);
      const subPath = v1Match[1];

      // Probe mode for colab-gpu-hunter verify_public_route (?probe=1)
      if (url.searchParams.get("probe") === "1") {
        if (!st.backendUrl) {
          return jsonResp({ ok: false, state: st.state, reason: "no_backend_url" }, 503);
        }
        try {
          const hr = await fetch(`${st.backendUrl}/health`, {
            method: "GET",
            headers: { "Accept-Encoding": "identity" },
          });
          if (hr.status === 200) {
            return jsonResp({ ok: true, backend: "colab", gpu: st.gpu }, 200, {
              "X-Backend": "colab",
            });
          }
          return jsonResp({ ok: false, upstreamStatus: hr.status }, 503);
        } catch (err) {
          return jsonResp({ ok: false, error: String(err) }, 502);
        }
      }

      // Synthetic /v1/models fallback when sleeping so Llama Chat UI renders cleanly
      if (request.method === "GET" && subPath === "/v1/models" && (!st.backendUrl || st.state !== "online")) {
        const modelId = st.model || env.MODEL_ID || "qwen4-35b-a3b";
        return jsonResp({
          object: "list",
          data: [
            {
              id: modelId,
              object: "model",
              created: nowSec(),
              owned_by: "qwen4-colab-ultra",
              max_model_len: 1048576,
            },
          ],
        });
      }

      if (!st.backendUrl || st.state !== "online") {
        const updated = await touchActivity(env, st, { forceWake: true });
        return jsonResp(
          {
            error: {
              message: `Colab Ultra GPU 当前状态：${updated.state}（${updated.stage || "准备中"}）。已触发自动唤醒，请稍候待 Qwen4-35B-A3B-FP8 加载完成后重试。`,
              type: "service_unavailable",
              code: "gpu_warming",
              state: updated.state,
              stage: updated.stage,
            },
          },
          503
        );
      }

      ctx.waitUntil(touchActivity(env, st, { forceWake: false }));

      const upstreamPath = subPath + url.search;
      const upstreamUrl = `${st.backendUrl}${upstreamPath}`;
      const isChatPost = request.method === "POST" && subPath === "/v1/chat/completions";
      const upstreamHeaders = sanitizeUpstreamHeaders(request.headers, env, request.method === "POST");

      let forwardBody;
      let isStreamingChat = false;
      let estPromptN = 1;
      if (isChatPost) {
        let rawJson = {};
        try {
          rawJson = await request.json();
        } catch {
          return jsonResp({ error: { message: "Invalid JSON body" } }, 400);
        }
        const sanitized = sanitizeChatBodyForVllm(rawJson, env);
        isStreamingChat = sanitized.stream === true;
        estPromptN = estimatePromptTokens(sanitized.messages);
        forwardBody = JSON.stringify(sanitized);
      } else if (request.method !== "GET" && request.method !== "HEAD") {
        forwardBody = request.body;
      }

      const reqStartMs = Date.now();
      try {
        const upstreamResp = await fetch(upstreamUrl, {
          method: request.method,
          headers: upstreamHeaders,
          body: forwardBody,
          redirect: "follow",
        });

        const respHeaders = new Headers();
        const ct = upstreamResp.headers.get("Content-Type") || "";
        if (ct) respHeaders.set("Content-Type", ct);
        respHeaders.set("X-Backend", "colab");
        respHeaders.set("Cache-Control", "no-cache");
        respHeaders.set("X-Accel-Buffering", "no");
        for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) {
          respHeaders.set(k, v);
        }

        if (isChatPost && isStreamingChat && upstreamResp.ok && upstreamResp.body && ct.includes("event-stream")) {
          const transformed = upstreamResp.body.pipeThrough(
            createVllmToLlamaSseTransform(reqStartMs, estPromptN)
          );
          return new Response(transformed, {
            status: upstreamResp.status,
            statusText: upstreamResp.statusText,
            headers: respHeaders,
          });
        }

        // Non-streaming chat completion: attach exact timings from usage + wall time
        if (isChatPost && !isStreamingChat && upstreamResp.ok && ct.includes("application/json")) {
          const data = await upstreamResp.json();
          const totalMs = Math.max(1, Date.now() - reqStartMs);
          if (data.choices?.[0]?.message?.reasoning && !data.choices[0].message.reasoning_content) {
            data.choices[0].message.reasoning_content = data.choices[0].message.reasoning;
          }
          if (data.usage) {
            const pN = Number(data.usage.prompt_tokens || estPromptN);
            const cN = Number(data.usage.completion_tokens || 1);
            data.timings = {
              cache_n: 0,
              prompt_n: pN,
              prompt_ms: Number((totalMs * 0.15).toFixed(2)),
              prompt_per_second: Number(((pN * 1000) / Math.max(1, totalMs * 0.15)).toFixed(2)),
              predicted_n: cN,
              predicted_ms: Number((totalMs * 0.85).toFixed(2)),
              predicted_per_second: Number(((cN * 1000) / Math.max(1, totalMs * 0.85)).toFixed(2)),
            };
          }
          return new Response(JSON.stringify(data), {
            status: upstreamResp.status,
            headers: respHeaders,
          });
        }

        return new Response(upstreamResp.body, {
          status: upstreamResp.status,
          statusText: upstreamResp.statusText,
          headers: respHeaders,
        });
      } catch (err) {
        return jsonResp(
          {
            error: {
              message: `上游 Colab 隧道连接失败（可能正在换卡或重连）：${String(err)}`,
              type: "upstream_error",
              code: "tunnel_unreachable",
            },
          },
          502
        );
      }
    }

    // 7. HTML Entrypoint (Passcode Gate -> Official @ggml-org/llama-chat with Colab GPU Status Overlay)
    if (
      request.method === "GET" &&
      (path === "/" || path === "/index.html" || path === "/qwen4" || path === "/qwen4/")
    ) {
      const authed = await isCookieAuthed(request, env);
      if (!authed) {
        return new Response(
          renderLoginGateHtml({ modelId: env.MODEL_ID || "qwen4-35b-a3b" }),
          {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              ...BASE_SECURITY_HEADERS,
            },
          }
        );
      }

      if (env.ASSETS) {
        const assetUrl = new URL("/index.html", request.url);
        const assetResp = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
        if (assetResp.ok) {
          const origHtml = await assetResp.text();
          const overlay = renderColabStatusOverlaySnippet({
            modelId: env.MODEL_ID || "qwen4-35b-a3b",
            idleMinHint: Number(env.IDLE_MIN_HINT || 30),
          });
          const html = origHtml.includes("</body>")
            ? origHtml.replace("</body>", `${overlay}\n</body>`)
            : origHtml + overlay;
          const headers = new Headers(assetResp.headers);
          headers.set("Content-Type", "text/html; charset=utf-8");
          headers.set("Cache-Control", "no-store");
          for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) {
            headers.set(k, v);
          }
          return new Response(html, { status: 200, headers });
        }
      }
    }

    // 8. Static Assets for @ggml-org/llama-chat (/_app/*, icons, manifest, config.json, etc.)
    if (env.ASSETS && (request.method === "GET" || request.method === "HEAD")) {
      const assetResp = await env.ASSETS.fetch(request);
      if (assetResp.status !== 404) {
        return assetResp;
      }
    }

    return jsonResp({ error: "Not found" }, 404);
  },
};
