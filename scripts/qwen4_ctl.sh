#!/usr/bin/env bash
# Convenience control script for Qwen4-35B-A3B-FP8 on Colab Ultra + Cloudflare Worker.
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SEC_DIR="${HOME}/.config/colab-gpu-hunter"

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
      INTERNAL_TOKEN="$(tr -d '\r\n' < "${SEC_DIR}/internal_token.txt")"
      curl -sS -H "X-Internal-Token: ${INTERNAL_TOKEN}" "${WORKER_URL}/api/status" | python3 -m json.tool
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
    echo "Web Passcode : $(tr -d '\r\n' < "${SEC_DIR}/passcode.txt")"
    echo "API Key      : $(tr -d '\r\n' < "${SEC_DIR}/api_key.txt")"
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
    echo "Usage: $0 {start [G4,H100] [interval] [idle_min]|stop|status|logs|wake|creds|test}"
    exit 1
    ;;
esac
