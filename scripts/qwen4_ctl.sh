#!/usr/bin/env bash
# Convenience control script for Qwen4-35B-A3B-FP8 on Colab Ultra + Cloudflare Worker.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SEC_DIR="${HOME}/.config/colab-gpu-hunter"
USERS_FILE="${SEC_DIR}/users.json"

export PATH="$HOME/.local/bin:$PATH"
cd "$REPO_DIR"

WORKER_URL="${CF_WORKER_URL:-}"
if [[ -z "$WORKER_URL" && -f "${REPO_DIR}/config.json" ]]; then
  WORKER_URL="$(python3 -c 'import json; d=json.load(open("config.json")); print((d.get("workload",{}).get("extra_env",{}).get("CF_WORKER_URL") or "").rstrip("/"))' 2>/dev/null || true)"
fi

require_worker_url() {
  if [[ -z "$WORKER_URL" ]]; then
    echo "Error: CF_WORKER_URL not configured in config.json or environment." >&2
    exit 1
  fi
}

internal_token() {
  tr -d '\r\n' < "${SEC_DIR}/internal_token.txt"
}

cmd="${1:-status}"
case "$cmd" in
  start)
    python3 -m colab_hunter start --order "${2:-G4,H100}" --interval "${3:-90}" --idle-min "${4:-30}"
    ;;
  stop)
    python3 -m colab_hunter stop
    ;;
  status)
    python3 -m colab_hunter status
    if [[ -n "$WORKER_URL" ]]; then
      echo ""
      echo "Worker /api/status:"
      curl -sS -H "X-Internal-Token: $(internal_token)" "${WORKER_URL}/api/status" | python3 -m json.tool
    fi
    ;;
  logs)
    tail -n "${2:-80}" -f "${SEC_DIR}/hunter.log"
    ;;
  wake)
    require_worker_url
    API_KEY="$(tr -d '\r\n' < "${SEC_DIR}/api_key.txt")"
    curl -sS -X POST "${WORKER_URL}/api/wake" -H "Authorization: Bearer ${API_KEY}" | python3 -m json.tool
    ;;
  creds)
    require_worker_url
    echo "Web Chat URL : ${WORKER_URL}/"
    echo "OpenAI Base  : ${WORKER_URL}/v1"
    echo "Model ID     : qwen4-35b-a3b"
    echo "Admin Pass   : $(tr -d '\r\n' < "${SEC_DIR}/passcode.txt")"
    echo "Admin APIKey : $(tr -d '\r\n' < "${SEC_DIR}/api_key.txt")"
    if [[ -f "$USERS_FILE" ]]; then
      echo ""
      echo "Sub-user credentials (${USERS_FILE}):"
      python3 - "$USERS_FILE" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
for uid, info in sorted(data.items()):
    print(f"  - {uid} ({info.get('label', uid)}): passcode={info.get('passcode','-')} | api_key={info.get('apiKey','-')}")
PY
    fi
    ;;
  usage)
    require_worker_url
    DAYS="${2:-14}"
    RAW_JSON="$(curl -sS -H "X-Internal-Token: $(internal_token)" "${WORKER_URL}/api/admin/usage?days=${DAYS}")"
    python3 - "$RAW_JSON" <<'PY'
import datetime, json, sys
d = json.loads(sys.argv[1])
if not d.get("ok"):
    print("Error:", d)
    sys.exit(1)
t = d["totals"]
print(f"=== Qwen4 Usage Report (today={d['today']}, last {d['days']}d) ===")
print(f"Total requests: {t['requests']:,} (today: {t['todayRequests']:,}) | Total tokens: {t['totalTokens']:,} (today: {t['todayTokens']:,}) | Reasoning: {t['reasoningTokens']:,} | Wakes: {t['wakes']:,}")
print("")
print(f"{'USER':<14} {'STATUS':<7} {'TODAY(R/T)':<16} {'REQS(W/A)':<15} {'PROMPT':>10} {'COMP':>10} {'REASON':>10} {'TOTAL':>11} {'WAKE':>5}")
print("-" * 106)
for u in d.get("byUser", []):
    st = "on" if u.get("enabled") else "off"
    td = f"{u['todayRequests']}/{u['todayTokens']}"
    rq = f"{u['requests']}({u['webRequests']}/{u['apiRequests']})"
    print(f"{u['id']:<14} {st:<7} {td:<16} {rq:<15} {u['promptTokens']:>10,} {u['completionTokens']:>10,} {u['reasoningTokens']:>10,} {u['totalTokens']:>11,} {u['wakeCount']:>5}")
recent = d.get("recent", [])[:10]
if recent:
    print("\nRecent events:")
    for ev in recent:
        ts = datetime.datetime.fromtimestamp(ev["ts"]).strftime("%m-%d %H:%M:%S")
        tps = f"{ev['decodeTps']} tk/s" if ev.get("decodeTps") else "-"
        print(f"  {ts} | {ev['userId']:<12} | {ev['channel']:<3} | {ev['endpoint']:<20} | {ev['promptTokens']}->{ev['completionTokens']} ({ev['reasoningTokens']}r) | {tps}")
PY
    ;;
  users)
    require_worker_url
    RAW_JSON="$(curl -sS -H "X-Internal-Token: $(internal_token)" "${WORKER_URL}/api/admin/users")"
    python3 - "$RAW_JSON" <<'PY'
import json, sys
d = json.loads(sys.argv[1])
if not d.get("ok"):
    print("Error:", d)
    sys.exit(1)
print(f"{'ID':<14} {'LABEL':<18} {'ROLE':<7} {'STATE':<6} {'PASSCODE':<15} {'API_KEY':<16}")
print("-" * 82)
for u in d.get("users", []):
    st = "on" if u.get("enabled") else "off"
    print(f"{u['id']:<14} {u['label']:<18} {u['role']:<7} {st:<6} {u.get('passcodeHint') or '-':<15} {u.get('apiKeyHint') or '-':<16}")
PY
    ;;
  user-add)
    require_worker_url
    UID_ARG="${2:?Usage: $0 user-add <id> [label] [passcode]}"
    LABEL_ARG="${3:-$UID_ARG}"
    PASS_ARG="${4:-}"
    RESP="$(python3 - "$WORKER_URL" "$(internal_token)" "$UID_ARG" "$LABEL_ARG" "$PASS_ARG" "$USERS_FILE" <<'PY'
import json, os, sys, urllib.error, urllib.request
base, tok, uid, label, passcode, ufile = sys.argv[1:7]
payload = {"id": uid, "label": label, "createApiKey": True}
if passcode:
    payload["passcode"] = passcode
req = urllib.request.Request(
    base + "/api/admin/users",
    data=json.dumps(payload).encode(),
    headers={"Content-Type": "application/json", "X-Internal-Token": tok, "User-Agent": "colab-gpu-hunter/1.0"},
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=15) as r:
        data = json.loads(r.read().decode())
except urllib.error.HTTPError as exc:
    print(exc.read().decode(), file=sys.stderr)
    sys.exit(1)
store = {}
if os.path.isfile(ufile):
    try:
        store = json.load(open(ufile, encoding="utf-8"))
    except Exception:
        store = {}
store[data["user"]["id"]] = {
    "label": data["user"]["label"],
    "passcode": data.get("passcode"),
    "apiKey": data.get("apiKey"),
}
fd = os.open(ufile, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
with os.fdopen(fd, "w", encoding="utf-8") as fh:
    json.dump(store, fh, ensure_ascii=False, indent=2)
print(json.dumps(data, ensure_ascii=False, indent=2))
PY
)"
    echo "$RESP"
    ;;
  user-toggle)
    require_worker_url
    UID_ARG="${2:?Usage: $0 user-toggle <id> <on|off>}"
    MODE_ARG="${3:?Usage: $0 user-toggle <id> <on|off>}"
    EN_JSON="true"
    [[ "$MODE_ARG" == "off" || "$MODE_ARG" == "0" || "$MODE_ARG" == "false" ]] && EN_JSON="false"
    curl -sS -X PATCH "${WORKER_URL}/api/admin/users/${UID_ARG}" \
      -H "X-Internal-Token: $(internal_token)" \
      -H "Content-Type: application/json" \
      -d "{\"enabled\": ${EN_JSON}}" | python3 -m json.tool
    ;;
  user-del)
    require_worker_url
    UID_ARG="${2:?Usage: $0 user-del <id>}"
    curl -sS -X DELETE "${WORKER_URL}/api/admin/users/${UID_ARG}" \
      -H "X-Internal-Token: $(internal_token)" | python3 -m json.tool
    if [[ -f "$USERS_FILE" ]]; then
      python3 - "$USERS_FILE" "$UID_ARG" <<'PY'
import json, os, sys
ufile, uid = sys.argv[1:3]
store = json.load(open(ufile, encoding="utf-8"))
if uid in store:
    del store[uid]
    fd = os.open(ufile, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(store, fh, ensure_ascii=False, indent=2)
PY
    fi
    ;;
  test)
    require_worker_url
    API_KEY="$(tr -d '\r\n' < "${SEC_DIR}/api_key.txt")"
    curl -sS "${WORKER_URL}/v1/chat/completions" \
      -H "Authorization: Bearer ${API_KEY}" \
      -H "Content-Type: application/json" \
      -d '{"model":"qwen4-35b-a3b","messages":[{"role":"user","content":"用一句话介绍你自己"}],"reasoning_effort":"low","max_tokens":256}' \
      | python3 -m json.tool
    ;;
  *)
    echo "Usage: $0 {start [G4,H100] [interval] [idle_min]|stop|status|logs|wake|creds|usage [days]|users|user-add <id> [label] [pass]|user-toggle <id> <on|off>|user-del <id>|test}"
    exit 1
    ;;
esac
