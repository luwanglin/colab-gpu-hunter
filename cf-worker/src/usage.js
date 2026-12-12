// Multi-user passcode / API key management & atomic Cloudflare D1 usage analytics

const TZ_OFFSET_MS = 8 * 3600 * 1000; // Asia/Shanghai (UTC+8) for daily rollups
const USER_ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;

export function nowSec() {
  return Math.floor(Date.now() / 1000);
}

export function todayStr(offsetDays = 0) {
  const ms = Date.now() + TZ_OFFSET_MS + offsetDays * 86400 * 1000;
  return new Date(ms).toISOString().slice(0, 10);
}

export async function hmacHex(secret, message) {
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

function randomHex(byteLen) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function generatePasscode() {
  return `q4-${randomHex(6)}`;
}

export function generateApiKey() {
  return `sk-q4-${randomHex(20)}`;
}

export function maskSecret(raw) {
  const s = String(raw || "");
  if (!s) return "";
  if (s.length <= 8) return s.slice(0, 2) + "…" + s.slice(-2);
  return s.slice(0, 6) + "…" + s.slice(-4);
}

function getHashSecret(env) {
  return env.SESSION_SECRET || env.ACCESS_PASSCODE || "qwen4-local-fallback";
}

export async function hashCredential(env, kind, rawValue) {
  return hmacHex(getHashSecret(env), `${kind}:${String(rawValue || "").trim()}`);
}

export function normalizeUserId(raw) {
  const id = String(raw || "").trim().toLowerCase();
  if (!USER_ID_RE.test(id)) return "";
  return id;
}

export async function findUserByPasscode(env, passcode) {
  if (!env.USAGE_DB || !passcode) return null;
  try {
    const hash = await hashCredential(env, "pass", passcode);
    const row = await env.USAGE_DB.prepare(
      "SELECT id, label, role, enabled FROM users WHERE passcode_hash = ? LIMIT 1"
    )
      .bind(hash)
      .first();
    if (!row) return null;
    return {
      id: row.id,
      label: row.label,
      role: row.role || "user",
      enabled: Number(row.enabled) === 1,
    };
  } catch {
    return null;
  }
}

export async function findUserByApiKey(env, apiKey) {
  if (!env.USAGE_DB || !apiKey) return null;
  try {
    const hash = await hashCredential(env, "key", apiKey);
    const row = await env.USAGE_DB.prepare(
      "SELECT id, label, role, enabled FROM users WHERE api_key_hash = ? LIMIT 1"
    )
      .bind(hash)
      .first();
    if (!row) return null;
    return {
      id: row.id,
      label: row.label,
      role: row.role || "user",
      enabled: Number(row.enabled) === 1,
    };
  } catch {
    return null;
  }
}

export async function findUserById(env, userId) {
  if (!env.USAGE_DB || !userId) return null;
  try {
    const row = await env.USAGE_DB.prepare(
      "SELECT id, label, role, enabled, passcode_hint, api_key_hint, created_at, last_seen_at, note FROM users WHERE id = ? LIMIT 1"
    )
      .bind(userId)
      .first();
    if (!row) return null;
    return {
      id: row.id,
      label: row.label,
      role: row.role || "user",
      enabled: Number(row.enabled) === 1,
      passcodeHint: row.passcode_hint || "",
      apiKeyHint: row.api_key_hint || "",
      createdAt: Number(row.created_at || 0),
      lastSeenAt: Number(row.last_seen_at || 0),
      note: row.note || "",
    };
  } catch {
    return null;
  }
}

export async function touchUserSeen(env, userId) {
  if (!env.USAGE_DB || !userId) return;
  try {
    await env.USAGE_DB.prepare(
      "UPDATE users SET last_seen_at = MAX(last_seen_at, ?) WHERE id = ?"
    )
      .bind(nowSec(), userId)
      .run();
  } catch {}
}

export async function recordChatUsage(env, record) {
  if (!env.USAGE_DB || !record) return;
  const ts = nowSec();
  const day = todayStr();
  const userId = String(record.userId || "admin");
  const channel = record.channel === "api" ? "api" : "web";
  const endpoint = String(record.endpoint || "/v1/chat/completions");
  const model = String(record.model || "");
  const engine = String(record.engine || "");
  const promptTokens = Math.max(0, Math.round(Number(record.promptTokens || 0)));
  const completionTokens = Math.max(0, Math.round(Number(record.completionTokens || 0)));
  const reasoningTokens = Math.max(0, Math.round(Number(record.reasoningTokens || 0)));
  const totalTokens = Math.max(
    promptTokens + completionTokens,
    Math.round(Number(record.totalTokens || 0))
  );
  const durationMs = Math.max(0, Math.round(Number(record.durationMs || 0)));
  const decodeTps = Number(Number(record.decodeTps || 0).toFixed(2));
  const status = Number(record.status || 200);

  try {
    await env.USAGE_DB.batch([
      env.USAGE_DB.prepare(
        `INSERT INTO usage_daily (
          day, user_id, channel, requests, prompt_tokens, completion_tokens,
          reasoning_tokens, total_tokens, wake_count, last_req_at
        ) VALUES (?, ?, ?, 1, ?, ?, ?, ?, 0, ?)
        ON CONFLICT(day, user_id, channel) DO UPDATE SET
          requests = requests + 1,
          prompt_tokens = prompt_tokens + excluded.prompt_tokens,
          completion_tokens = completion_tokens + excluded.completion_tokens,
          reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens,
          total_tokens = total_tokens + excluded.total_tokens,
          last_req_at = MAX(last_req_at, excluded.last_req_at)`
      ).bind(day, userId, channel, promptTokens, completionTokens, reasoningTokens, totalTokens, ts),
      env.USAGE_DB.prepare(
        `INSERT INTO usage_events (
          ts, day, user_id, channel, endpoint, model, engine,
          prompt_tokens, completion_tokens, reasoning_tokens, total_tokens,
          duration_ms, decode_tps, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        ts,
        day,
        userId,
        channel,
        endpoint,
        model,
        engine,
        promptTokens,
        completionTokens,
        reasoningTokens,
        totalTokens,
        durationMs,
        decodeTps,
        status
      ),
      env.USAGE_DB.prepare(
        "UPDATE users SET last_seen_at = MAX(last_seen_at, ?) WHERE id = ?"
      ).bind(ts, userId),
    ]);
  } catch {}
}

export async function recordWakeUsage(env, { userId = "admin", channel = "web", endpoint = "/api/wake" } = {}) {
  if (!env.USAGE_DB) return;
  const ts = nowSec();
  const day = todayStr();
  const ch = channel === "api" ? "api" : "web";
  try {
    await env.USAGE_DB.batch([
      env.USAGE_DB.prepare(
        `INSERT INTO usage_daily (
          day, user_id, channel, requests, prompt_tokens, completion_tokens,
          reasoning_tokens, total_tokens, wake_count, last_req_at
        ) VALUES (?, ?, ?, 0, 0, 0, 0, 0, 1, ?)
        ON CONFLICT(day, user_id, channel) DO UPDATE SET
          wake_count = wake_count + 1,
          last_req_at = MAX(last_req_at, excluded.last_req_at)`
      ).bind(day, userId, ch, ts),
      env.USAGE_DB.prepare(
        `INSERT INTO usage_events (
          ts, day, user_id, channel, endpoint, model, engine,
          prompt_tokens, completion_tokens, reasoning_tokens, total_tokens,
          duration_ms, decode_tps, status
        ) VALUES (?, ?, ?, ?, ?, '', '', 0, 0, 0, 0, 0, 0, 200)`
      ).bind(ts, day, userId, ch, endpoint),
      env.USAGE_DB.prepare(
        "UPDATE users SET last_seen_at = MAX(last_seen_at, ?) WHERE id = ?"
      ).bind(ts, userId),
    ]);
  } catch {}
}

export async function listUsers(env) {
  const out = [];
  let hasAdminRow = false;
  if (env.USAGE_DB) {
    const res = await env.USAGE_DB.prepare(
      "SELECT id, label, role, enabled, passcode_hint, api_key_hint, created_at, last_seen_at, note FROM users ORDER BY CASE WHEN id = 'admin' THEN 0 ELSE 1 END, created_at ASC"
    ).all();
    for (const row of res.results || []) {
      if (row.id === "admin") hasAdminRow = true;
      out.push({
        id: row.id,
        label: row.label,
        role: row.role || "user",
        enabled: Number(row.enabled) === 1,
        passcodeHint: row.passcode_hint || "",
        apiKeyHint: row.api_key_hint || "",
        createdAt: Number(row.created_at || 0),
        lastSeenAt: Number(row.last_seen_at || 0),
        note: row.note || "",
        isRoot: row.id === "admin",
      });
    }
  }
  if (!hasAdminRow) {
    out.unshift({
      id: "admin",
      label: "管理员 (主口令)",
      role: "admin",
      enabled: true,
      passcodeHint: maskSecret(env.ACCESS_PASSCODE || ""),
      apiKeyHint: maskSecret(env.API_KEY || ""),
      createdAt: 0,
      lastSeenAt: 0,
      note: "Root Worker Secret",
      isRoot: true,
    });
  }
  return out;
}

export async function createUser(env, input) {
  if (!env.USAGE_DB) {
    return { ok: false, status: 503, error: "USAGE_DB (D1) is not configured" };
  }
  const id = normalizeUserId(input.id);
  if (!id) {
    return {
      ok: false,
      status: 400,
      error: "账号 ID 格式无效（仅支持小写字母、数字、._-，长度 1-32）",
    };
  }
  if (id === "admin") {
    return { ok: false, status: 400, error: "admin 为保留主账号，请使用其他 ID" };
  }
  const existing = await findUserById(env, id);
  if (existing) {
    return { ok: false, status: 409, error: `账号 ${id} 已存在` };
  }

  const label = String(input.label || id).trim().slice(0, 64) || id;
  const role = input.role === "admin" ? "admin" : "user";
  const note = String(input.note || "").trim().slice(0, 200);
  const passcode = String(input.passcode || "").trim() || generatePasscode();
  const wantApiKey = input.createApiKey !== false;
  const apiKey =
    String(input.apiKey || "").trim() || (wantApiKey ? generateApiKey() : "");

  if (passcode.length < 6) {
    return { ok: false, status: 400, error: "口令长度至少 6 位" };
  }
  if (apiKey && apiKey.length < 12) {
    return { ok: false, status: 400, error: "API Key 长度至少 12 位" };
  }

  const passcodeHash = await hashCredential(env, "pass", passcode);
  const apiKeyHash = apiKey ? await hashCredential(env, "key", apiKey) : null;
  const ts = nowSec();

  try {
    await env.USAGE_DB.prepare(
      `INSERT INTO users (
        id, label, role, passcode_hash, passcode_hint, api_key_hash, api_key_hint,
        enabled, created_at, last_seen_at, note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 0, ?)`
    )
      .bind(
        id,
        label,
        role,
        passcodeHash,
        maskSecret(passcode),
        apiKeyHash,
        apiKey ? maskSecret(apiKey) : "",
        ts,
        note
      )
      .run();
  } catch (err) {
    const msg = String(err || "");
    if (msg.includes("UNIQUE")) {
      return { ok: false, status: 409, error: "口令或 API Key 与现有账号冲突，请重试" };
    }
    return { ok: false, status: 500, error: `写入 D1 失败: ${msg}` };
  }

  const user = await findUserById(env, id);
  return {
    ok: true,
    status: 201,
    user,
    passcode,
    apiKey: apiKey || null,
  };
}

export async function updateUser(env, rawId, patch) {
  if (!env.USAGE_DB) {
    return { ok: false, status: 503, error: "USAGE_DB (D1) is not configured" };
  }
  const id = normalizeUserId(rawId);
  if (!id || id === "admin") {
    return { ok: false, status: 400, error: "不支持通过接口修改主账号 admin" };
  }
  const existing = await findUserById(env, id);
  if (!existing) {
    return { ok: false, status: 404, error: `账号 ${id} 不存在` };
  }

  const sets = [];
  const binds = [];
  let newPasscode = null;
  let newApiKey = null;

  if (typeof patch.label === "string" && patch.label.trim()) {
    sets.push("label = ?");
    binds.push(patch.label.trim().slice(0, 64));
  }
  if (typeof patch.note === "string") {
    sets.push("note = ?");
    binds.push(patch.note.trim().slice(0, 200));
  }
  if (typeof patch.enabled === "boolean") {
    sets.push("enabled = ?");
    binds.push(patch.enabled ? 1 : 0);
  }
  if (patch.role === "admin" || patch.role === "user") {
    sets.push("role = ?");
    binds.push(patch.role);
  }

  if (patch.rotatePasscode || (typeof patch.passcode === "string" && patch.passcode.trim())) {
    const rawPass =
      typeof patch.passcode === "string" && patch.passcode.trim()
        ? patch.passcode.trim()
        : generatePasscode();
    if (rawPass.length < 6) {
      return { ok: false, status: 400, error: "口令长度至少 6 位" };
    }
    newPasscode = rawPass;
    sets.push("passcode_hash = ?", "passcode_hint = ?");
    binds.push(await hashCredential(env, "pass", rawPass), maskSecret(rawPass));
  }

  if (patch.clearApiKey) {
    sets.push("api_key_hash = NULL", "api_key_hint = ''");
  } else if (patch.rotateApiKey || (typeof patch.apiKey === "string" && patch.apiKey.trim())) {
    const rawKey =
      typeof patch.apiKey === "string" && patch.apiKey.trim()
        ? patch.apiKey.trim()
        : generateApiKey();
    if (rawKey.length < 12) {
      return { ok: false, status: 400, error: "API Key 长度至少 12 位" };
    }
    newApiKey = rawKey;
    sets.push("api_key_hash = ?", "api_key_hint = ?");
    binds.push(await hashCredential(env, "key", rawKey), maskSecret(rawKey));
  }

  if (sets.length === 0) {
    return { ok: true, status: 200, user: existing };
  }

  binds.push(id);
  try {
    await env.USAGE_DB.prepare(`UPDATE users SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...binds)
      .run();
  } catch (err) {
    const msg = String(err || "");
    if (msg.includes("UNIQUE")) {
      return { ok: false, status: 409, error: "口令或 API Key 与现有账号冲突" };
    }
    return { ok: false, status: 500, error: `更新失败: ${msg}` };
  }

  const updated = await findUserById(env, id);
  return {
    ok: true,
    status: 200,
    user: updated,
    ...(newPasscode ? { passcode: newPasscode } : {}),
    ...(newApiKey ? { apiKey: newApiKey } : {}),
  };
}

export async function deleteUser(env, rawId, { purgeUsage = false } = {}) {
  if (!env.USAGE_DB) {
    return { ok: false, status: 503, error: "USAGE_DB (D1) is not configured" };
  }
  const id = normalizeUserId(rawId);
  if (!id || id === "admin") {
    return { ok: false, status: 400, error: "不能删除主账号 admin" };
  }
  const stmts = [env.USAGE_DB.prepare("DELETE FROM users WHERE id = ?").bind(id)];
  if (purgeUsage) {
    stmts.push(env.USAGE_DB.prepare("DELETE FROM usage_daily WHERE user_id = ?").bind(id));
    stmts.push(env.USAGE_DB.prepare("DELETE FROM usage_events WHERE user_id = ?").bind(id));
  }
  await env.USAGE_DB.batch(stmts);
  return { ok: true, status: 200, deleted: id };
}

export async function getUsageReport(env, { days = 14 } = {}) {
  const safeDays = Math.min(90, Math.max(1, Number(days) || 14));
  const today = todayStr();
  const sinceDay = todayStr(-(safeDays - 1));
  const usersList = await listUsers(env);

  if (!env.USAGE_DB) {
    return {
      today,
      days: safeDays,
      totals: {
        requests: 0,
        todayRequests: 0,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        todayTokens: 0,
        wakes: 0,
      },
      byUser: usersList,
      daily: [],
      recent: [],
    };
  }

  const [allAggRes, todayAggRes, dailyRes, recentRes] = await env.USAGE_DB.batch([
    env.USAGE_DB.prepare(
      `SELECT
         user_id,
         SUM(requests) AS requests,
         SUM(CASE WHEN channel = 'web' THEN requests ELSE 0 END) AS web_requests,
         SUM(CASE WHEN channel = 'api' THEN requests ELSE 0 END) AS api_requests,
         SUM(prompt_tokens) AS prompt_tokens,
         SUM(completion_tokens) AS completion_tokens,
         SUM(reasoning_tokens) AS reasoning_tokens,
         SUM(total_tokens) AS total_tokens,
         SUM(wake_count) AS wake_count,
         MAX(last_req_at) AS last_req_at
       FROM usage_daily
       GROUP BY user_id`
    ),
    env.USAGE_DB.prepare(
      `SELECT
         user_id,
         SUM(requests) AS today_requests,
         SUM(total_tokens) AS today_tokens,
         SUM(wake_count) AS today_wakes
       FROM usage_daily
       WHERE day = ?
       GROUP BY user_id`
    ).bind(today),
    env.USAGE_DB.prepare(
      `SELECT
         day,
         SUM(requests) AS requests,
         SUM(prompt_tokens) AS prompt_tokens,
         SUM(completion_tokens) AS completion_tokens,
         SUM(reasoning_tokens) AS reasoning_tokens,
         SUM(total_tokens) AS total_tokens,
         SUM(wake_count) AS wake_count
       FROM usage_daily
       WHERE day >= ?
       GROUP BY day
       ORDER BY day DESC`
    ).bind(sinceDay),
    env.USAGE_DB.prepare(
      `SELECT
         id, ts, day, user_id, channel, endpoint, model, engine,
         prompt_tokens, completion_tokens, reasoning_tokens, total_tokens,
         duration_ms, decode_tps, status
       FROM usage_events
       ORDER BY id DESC
       LIMIT 30`
    ),
  ]);

  const userMap = new Map();
  for (const u of usersList) {
    userMap.set(u.id, {
      ...u,
      requests: 0,
      webRequests: 0,
      apiRequests: 0,
      todayRequests: 0,
      todayTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      totalTokens: 0,
      wakeCount: 0,
      lastReqAt: u.lastSeenAt || 0,
    });
  }

  const totals = {
    requests: 0,
    todayRequests: 0,
    promptTokens: 0,
    completionTokens: 0,
    reasoningTokens: 0,
    totalTokens: 0,
    todayTokens: 0,
    wakes: 0,
  };

  for (const r of allAggRes.results || []) {
    let entry = userMap.get(r.user_id);
    if (!entry) {
      entry = {
        id: r.user_id,
        label: `${r.user_id} (已删除)`,
        role: "user",
        enabled: false,
        passcodeHint: "",
        apiKeyHint: "",
        createdAt: 0,
        lastSeenAt: 0,
        note: "",
        isRoot: false,
        requests: 0,
        webRequests: 0,
        apiRequests: 0,
        todayRequests: 0,
        todayTokens: 0,
        promptTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        totalTokens: 0,
        wakeCount: 0,
        lastReqAt: 0,
      };
      userMap.set(r.user_id, entry);
    }
    entry.requests = Number(r.requests || 0);
    entry.webRequests = Number(r.web_requests || 0);
    entry.apiRequests = Number(r.api_requests || 0);
    entry.promptTokens = Number(r.prompt_tokens || 0);
    entry.completionTokens = Number(r.completion_tokens || 0);
    entry.reasoningTokens = Number(r.reasoning_tokens || 0);
    entry.totalTokens = Number(r.total_tokens || 0);
    entry.wakeCount = Number(r.wake_count || 0);
    entry.lastReqAt = Math.max(entry.lastReqAt || 0, Number(r.last_req_at || 0));

    totals.requests += entry.requests;
    totals.promptTokens += entry.promptTokens;
    totals.completionTokens += entry.completionTokens;
    totals.reasoningTokens += entry.reasoningTokens;
    totals.totalTokens += entry.totalTokens;
    totals.wakes += entry.wakeCount;
  }

  for (const r of todayAggRes.results || []) {
    const entry = userMap.get(r.user_id);
    if (entry) {
      entry.todayRequests = Number(r.today_requests || 0);
      entry.todayTokens = Number(r.today_tokens || 0);
    }
    totals.todayRequests += Number(r.today_requests || 0);
    totals.todayTokens += Number(r.today_tokens || 0);
  }

  const byUser = [...userMap.values()].sort((a, b) => {
    if (a.id === "admin") return -1;
    if (b.id === "admin") return 1;
    if (b.totalTokens !== a.totalTokens) return b.totalTokens - a.totalTokens;
    return (b.requests || 0) - (a.requests || 0);
  });

  const daily = (dailyRes.results || []).map((r) => ({
    day: r.day,
    requests: Number(r.requests || 0),
    promptTokens: Number(r.prompt_tokens || 0),
    completionTokens: Number(r.completion_tokens || 0),
    reasoningTokens: Number(r.reasoning_tokens || 0),
    totalTokens: Number(r.total_tokens || 0),
    wakeCount: Number(r.wake_count || 0),
  }));

  const recent = (recentRes.results || []).map((r) => ({
    id: Number(r.id),
    ts: Number(r.ts),
    day: r.day,
    userId: r.user_id,
    channel: r.channel,
    endpoint: r.endpoint,
    model: r.model || "",
    engine: r.engine || "",
    promptTokens: Number(r.prompt_tokens || 0),
    completionTokens: Number(r.completion_tokens || 0),
    reasoningTokens: Number(r.reasoning_tokens || 0),
    totalTokens: Number(r.total_tokens || 0),
    durationMs: Number(r.duration_ms || 0),
    decodeTps: Number(r.decode_tps || 0),
    status: Number(r.status || 200),
  }));

  return { today, days: safeDays, totals, byUser, daily, recent };
}
