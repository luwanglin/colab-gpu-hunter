#!/usr/bin/env bash
# Custom Colab workload for Qwen/Qwen4-35B-A3B-FP8 via vLLM (official recipe)
# with automatic cloudflared Quick Tunnel + Cloudflare Worker state registration.
set -euo pipefail

LOCAL_PORT="${CGH_LOCAL_PORT:-18080}"
MODEL_REPO="${QWEN4_MODEL_REPO:-Qwen/Qwen4-35B-A3B-FP8}"
MODEL_ALIAS="${QWEN4_MODEL_ALIAS:-qwen4-35b-a3b}"
MAX_MODEL_LEN="${QWEN4_MAX_MODEL_LEN:-auto}"
CF_WORKER_URL="${CF_WORKER_URL:-}"
CF_INTERNAL_TOKEN="${CF_INTERNAL_TOKEN:-}"
API_KEY="${CGH_API_KEY:-}"

GPU_NAME="$(nvidia-smi --query-gpu=name --format=csv,noheader | head -n1 | xargs)"
VRAM_MIB="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -n1 | xargs)"
COMPUTE_CAP="$(nvidia-smi --query-gpu=compute_cap --format=csv,noheader | head -n1 | xargs)"

echo "[qwen4-vllm] GPU=${GPU_NAME} VRAM=${VRAM_MIB}MiB CC=${COMPUTE_CAP} PORT=${LOCAL_PORT}"

report_state() {
  local st="$1"
  local stage="$2"
  local backend_url="${3:-}"
  if [[ -z "$CF_WORKER_URL" || -z "$CF_INTERNAL_TOKEN" ]]; then
    return 0
  fi
  python3 - "$CF_WORKER_URL" "$CF_INTERNAL_TOKEN" "$st" "$stage" "$GPU_NAME" "$VRAM_MIB" "$MODEL_ALIAS" "$backend_url" <<'PY' || true
import json, sys, urllib.request

base, token, st, stage, gpu, vram, model, burl = sys.argv[1:9]
payload = {
    "state": st,
    "stage": stage,
    "gpu": gpu,
    "vramMib": int(vram) if vram.isdigit() else 0,
    "model": model,
    "engine": "vllm",
}
if burl:
    payload["backendUrl"] = burl
req = urllib.request.Request(
    base.rstrip("/") + "/internal/state",
    data=json.dumps(payload).encode("utf-8"),
    headers={
        "Content-Type": "application/json",
        "X-Internal-Token": token,
        "User-Agent": "colab-gpu-hunter/1.0",
    },
    method="POST",
)
try:
    with urllib.request.urlopen(req, timeout=10) as r:
        r.read()
except Exception as exc:
    print(f"[qwen4-vllm] state report warning ({st}/{stage}): {exc}", flush=True)
PY
}

report_state "bootstrapping" "Preparing environment on ${GPU_NAME}"

# 1. Install cloudflared binary for zero-VPS HTTPS tunneling
mkdir -p /content/bin
CF_BIN="/content/bin/cloudflared"
if [[ ! -x "$CF_BIN" ]]; then
  echo "[qwen4-vllm] Downloading cloudflared..."
  curl -fsSL --retry 3 "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64" -o "$CF_BIN"
  chmod +x "$CF_BIN"
fi

# 2. Install uv & vLLM nightly (supports Qwen4 hybrid GDN + QSA + NVFP4 KV cache + MTP)
export PATH="$HOME/.local/bin:/content/vllm-venv/bin:$PATH"
if ! command -v uv >/dev/null 2>&1; then
  echo "[qwen4-vllm] Installing uv..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi

VENV_DIR="/content/vllm-venv"
unset UV_SYSTEM_PYTHON UV_PYTHON
if [[ ! -f "${VENV_DIR}/.qwen4_ready" ]]; then
  report_state "bootstrapping" "Installing vLLM nightly & Qwen4 dependencies (~2-3 min)"
  echo "[qwen4-vllm] Creating venv and installing vLLM nightly..."
  # Clean any partial venv from an interrupted prior attempt
  rm -rf "$VENV_DIR"
  uv venv --no-config --python 3.12 --managed-python "$VENV_DIR" || uv venv --no-config "$VENV_DIR"
  # shellcheck disable=SC1091
  source "${VENV_DIR}/bin/activate"
  uv pip install --no-config --python "${VENV_DIR}/bin/python" -U vllm --torch-backend=cu128 --extra-index-url https://wheels.vllm.ai/nightly
  uv pip install --no-config --python "${VENV_DIR}/bin/python" -U huggingface_hub hf_transfer tiktoken
  echo "[qwen4-vllm] Preloading FlashInfer kernels (best effort)..."
  "${VENV_DIR}/bin/flashinfer" download-kernels || true
  touch "${VENV_DIR}/.qwen4_ready"
else
  # shellcheck disable=SC1091
  source "${VENV_DIR}/bin/activate"
fi

# Ensure CUDA forward-compat libs (fixes cudaErrorUnsupportedPtxVersion on Colab G4/Blackwell)
for cdir in /usr/local/cuda-12.8/compat /usr/local/cuda/compat; do
  if [[ -d "$cdir" ]]; then
    export LD_LIBRARY_PATH="${cdir}:${LD_LIBRARY_PATH:-}"
  fi
done
VLLM_BIN="${VENV_DIR}/bin/vllm"
echo "[qwen4-vllm] Using binary: ${VLLM_BIN}"

# 3. Start cloudflared Quick Tunnel watchdog in background
rm -f /tmp/cgh_tunnel_url /tmp/cgh_cloudflared.log
cat >/tmp/cgh_cf_tunnel_loop.sh <<'TUNEOF'
#!/usr/bin/env bash
set -u
CF_BIN="$1"
LOCAL_PORT="$2"
CF_WORKER_URL="$3"
CF_INTERNAL_TOKEN="$4"
GPU_NAME="$5"
VRAM_MIB="$6"
MODEL_ALIAS="$7"

while true; do
  : > /tmp/cgh_cloudflared.log
  "$CF_BIN" tunnel --no-autoupdate --protocol http2 --url "http://127.0.0.1:${LOCAL_PORT}" >>/tmp/cgh_cloudflared.log 2>&1 &
  CF_PID=$!
  LAST_URL=""
  while kill -0 "$CF_PID" 2>/dev/null; do
    URL="$(grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' /tmp/cgh_cloudflared.log | head -n1 || true)"
    if [[ -n "$URL" && "$URL" != "$LAST_URL" ]]; then
      LAST_URL="$URL"
      echo "$URL" > /tmp/cgh_tunnel_url
      echo "[qwen4-vllm] TUNNEL_URL=${URL}"
      # If vLLM is already healthy, immediately re-register updated tunnel URL
      if curl -sf --max-time 2 "http://127.0.0.1:${LOCAL_PORT}/health" >/dev/null 2>&1 && [[ -n "$CF_WORKER_URL" && -n "$CF_INTERNAL_TOKEN" ]]; then
        python3 - "$CF_WORKER_URL" "$CF_INTERNAL_TOKEN" "$GPU_NAME" "$VRAM_MIB" "$MODEL_ALIAS" "$URL" <<'PY' || true
import json, sys, urllib.request
base, token, gpu, vram, model, burl = sys.argv[1:7]
payload = {"state": "online", "stage": "ready", "gpu": gpu, "vramMib": int(vram) if vram.isdigit() else 0, "model": model, "engine": "vllm", "backendUrl": burl}
req = urllib.request.Request(base.rstrip("/") + "/internal/state", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json", "X-Internal-Token": token, "User-Agent": "colab-gpu-hunter/1.0"}, method="POST")
try:
    urllib.request.urlopen(req, timeout=10).read()
except Exception:
    pass
PY
      fi
    fi
    sleep 2
  done
  wait "$CF_PID" || true
  sleep 3
done
TUNEOF
chmod +x /tmp/cgh_cf_tunnel_loop.sh

/tmp/cgh_cf_tunnel_loop.sh "$CF_BIN" "$LOCAL_PORT" "$CF_WORKER_URL" "$CF_INTERNAL_TOKEN" "$GPU_NAME" "$VRAM_MIB" "$MODEL_ALIAS" &
TUN_LOOP_PID=$!

# Wait up to 30s for initial tunnel URL
for _ in $(seq 1 15); do
  [[ -s /tmp/cgh_tunnel_url ]] && break
  sleep 2
done
INIT_TUN_URL="$(cat /tmp/cgh_tunnel_url 2>/dev/null || true)"
echo "[qwen4-vllm] Initial cloudflared URL: ${INIT_TUN_URL:-pending}"
report_state "bootstrapping" "Downloading & loading ${MODEL_REPO} (~4-7 min)" "$INIT_TUN_URL"

# 4. Background announcer: register ONLINE as soon as vLLM /health returns 200
(
  while true; do
    if curl -sf --max-time 2 "http://127.0.0.1:${LOCAL_PORT}/health" >/dev/null 2>&1; then
      TUN_URL="$(cat /tmp/cgh_tunnel_url 2>/dev/null || true)"
      if [[ -n "$TUN_URL" ]]; then
        report_state "online" "ready" "$TUN_URL"
        echo "[qwen4-vllm] Registered ONLINE with Worker (${TUN_URL})"
        break
      fi
    fi
    sleep 3
  done
) &
ANNOUNCE_PID=$!

cleanup() {
  kill "$ANNOUNCE_PID" "$TUN_LOOP_PID" "${VLLM_PID:-}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# 5. Build vLLM serve command from official Qwen4-35B-A3B recipe
export VLLM_USE_RUST_FRONTEND=1
export VLLM_ENGINE_READY_TIMEOUT_S=3600
export HF_HUB_ENABLE_HF_TRANSFER=1

KV_ARGS=()
CC_MAJOR="${COMPUTE_CAP%%.*}"
if [[ "${CC_MAJOR:-0}" -ge 9 ]]; then
  # Hopper (H100 SM90) & Blackwell (RTX PRO 6000 / G4 SM120): native NVFP4 KV cache + FP8 indexer
  KV_ARGS+=(--kv-cache-dtype nvfp4 --attention-config.indexer_kv_dtype fp8)
else
  # Ampere (A100 SM80) fallback
  KV_ARGS+=(--kv-cache-dtype auto)
fi

VLLM_CMD=(
  "$VLLM_BIN" serve "$MODEL_REPO"
  --host 127.0.0.1
  --port "$LOCAL_PORT"
  --served-model-name "$MODEL_ALIAS"
  --trust-remote-code
  --enable-prefix-caching
  --tensor-parallel-size 1
  --max-model-len "$MAX_MODEL_LEN"
  --disable-flashinfer-autotune
  "${KV_ARGS[@]}"
  --enable-auto-tool-choice
  --tool-call-parser qwen4
  --reasoning-parser qwen4
  --speculative-config '{"method":"mtp","num_speculative_tokens":3,"index_share_for_mtp_iteration":true}'
)

if [[ -n "$API_KEY" ]]; then
  VLLM_CMD+=(--api-key "$API_KEY")
fi

echo "[qwen4-vllm] Launching: ${VLLM_CMD[*]}"
"${VLLM_CMD[@]}" &
VLLM_PID=$!
wait "$VLLM_PID"
