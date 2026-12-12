#!/usr/bin/env bash
# Custom Colab workload for Qwen/Qwen4-35B-A3B-FP8 via SGLang (official PR #55182 recipe)
# with automatic cloudflared Quick Tunnel + Cloudflare Worker state registration.
set -euo pipefail

LOCAL_PORT="${CGH_LOCAL_PORT:-18080}"
MODEL_REPO="${QWEN4_MODEL_REPO:-Qwen/Qwen4-35B-A3B-FP8}"
MODEL_ALIAS="${QWEN4_MODEL_ALIAS:-qwen4-35b-a3b}"
SGLANG_REF="${SGLANG_PR_REF:-refs/pull/55182/head}"
SGLANG_REPO_URL="${SGLANG_REPO_URL:-https://github.com/sgl-project/sglang.git}"
SGLANG_MEM_FRACTION="${SGLANG_MEM_FRACTION_STATIC:-}"
SGLANG_EXTRA_ARGS="${SGLANG_EXTRA_ARGS:-}"
CF_WORKER_URL="${CF_WORKER_URL:-}"
CF_INTERNAL_TOKEN="${CF_INTERNAL_TOKEN:-}"
API_KEY="${CGH_API_KEY:-}"

GPU_NAME="$(nvidia-smi --query-gpu=name --format=csv,noheader | head -n1 | xargs)"
VRAM_MIB="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits | head -n1 | xargs)"
COMPUTE_CAP="$(nvidia-smi --query-gpu=compute_cap --format=csv,noheader | head -n1 | xargs)"
DRIVER_VER="$(nvidia-smi --query-gpu=driver_version --format=csv,noheader | head -n1 | xargs)"

echo "[qwen4-sglang] GPU=${GPU_NAME} VRAM=${VRAM_MIB}MiB CC=${COMPUTE_CAP} DRIVER=${DRIVER_VER} PORT=${LOCAL_PORT}"
echo "[qwen4-sglang] CUDA dirs: $(ls -d /usr/local/cuda* 2>/dev/null | tr '\n' ' ' || echo none)"
echo "[qwen4-sglang] nvcc: $(nvcc --version 2>/dev/null | tail -n1 || echo missing)"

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
    "engine": "sglang",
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
    print(f"[qwen4-sglang] state report warning ({st}/{stage}): {exc}", flush=True)
PY
}

report_state "bootstrapping" "Preparing SGLang environment on ${GPU_NAME}"

# Ensure C++ compiler exists for any JIT kernels
if ! command -v g++ >/dev/null 2>&1; then
  echo "[qwen4-sglang] Installing build-essential..."
  apt-get -qq update && apt-get -qq install -y build-essential || true
fi

# Configure CUDA_HOME (prefer CUDA 13 if installed, else /usr/local/cuda)
for cbase in /usr/local/cuda-13.2 /usr/local/cuda-13.1 /usr/local/cuda-13.0 /usr/local/cuda-13 /usr/local/cuda; do
  if [[ -d "$cbase" ]]; then
    export CUDA_HOME="$cbase"
    export PATH="${cbase}/bin:${PATH}"
    break
  fi
done
echo "[qwen4-sglang] CUDA_HOME=${CUDA_HOME:-unset}"

refresh_cuda_compat_ld() {
  for cdir in /usr/local/cuda-13.2/compat /usr/local/cuda-13.1/compat /usr/local/cuda-13.0/compat /usr/local/cuda-13/compat /usr/local/cuda/compat; do
    if [[ -d "$cdir" && ":${LD_LIBRARY_PATH:-}:" != *":${cdir}:"* ]]; then
      export LD_LIBRARY_PATH="${cdir}:${LD_LIBRARY_PATH:-}"
    fi
  done
}
refresh_cuda_compat_ld

# 1. Install cloudflared binary for zero-VPS HTTPS tunneling
mkdir -p /content/bin
CF_BIN="/content/bin/cloudflared"
if [[ ! -x "$CF_BIN" ]]; then
  echo "[qwen4-sglang] Downloading cloudflared..."
  curl -fsSL --retry 3 "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64" -o "$CF_BIN"
  chmod +x "$CF_BIN"
fi

# 2. Install uv & SGLang PR #55182 (Qwen4 day-0 support)
export PATH="$HOME/.local/bin:/content/sglang-venv/bin:$PATH"
if ! command -v uv >/dev/null 2>&1; then
  echo "[qwen4-sglang] Installing uv..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi

VENV_DIR="/content/sglang-venv"
SRC_DIR="/content/sglang-src"
unset UV_SYSTEM_PYTHON UV_PYTHON
if [[ ! -f "${VENV_DIR}/.qwen4_sglang_ready" ]]; then
  report_state "bootstrapping" "Installing SGLang (Qwen4 PR #55182) & CUDA 13 deps (~3-5 min)"
  echo "[qwen4-sglang] Creating managed Python 3.12 venv..."
  rm -rf "$VENV_DIR" "$SRC_DIR"
  uv venv --no-config --python 3.12 --managed-python "$VENV_DIR"
  # shellcheck disable=SC1091
  source "${VENV_DIR}/bin/activate"
  VENV_PY="${VENV_DIR}/bin/python"
  echo "[qwen4-sglang] Venv Python: $("${VENV_PY}" --version)"

  echo "[qwen4-sglang] Fetching SGLang source (${SGLANG_REF})..."
  mkdir -p "$SRC_DIR"
  git -C "$SRC_DIR" init -q
  git -C "$SRC_DIR" remote add origin "$SGLANG_REPO_URL"
  git -C "$SRC_DIR" fetch --depth 1 origin "$SGLANG_REF"
  git -C "$SRC_DIR" checkout -q --detach FETCH_HEAD
  echo "[qwen4-sglang] Checked out SGLang commit: $(git -C "$SRC_DIR" rev-parse --short HEAD)"

  export UV_LINK_MODE=copy
  export SGLANG_BUILD_RUST_EXTS=none

  echo "[qwen4-sglang] Installing build helpers, huggingface_hub, PyTorch 2.14.1 (cu130), and sglang-kernel..."
  uv pip install --no-config --python "$VENV_PY" --upgrade pip setuptools wheel setuptools-rust setuptools-scm huggingface_hub hf_transfer tiktoken
  uv pip install --no-config --python "$VENV_PY" --no-deps "sglang-kernel==0.4.11"
  uv pip install --no-config --python "$VENV_PY" --prerelease=allow --index-strategy unsafe-best-match \
    --extra-index-url https://download.pytorch.org/whl/cu130 \
    "torch==2.14.1"

  echo "[qwen4-sglang] Installing editable SGLang package & dependencies..."
  SGLANG_BUILD_RUST_EXTS=none uv pip install --no-config --python "$VENV_PY" \
    --prerelease=allow \
    --index-strategy unsafe-best-match \
    --extra-index-url https://download.pytorch.org/whl/cu130 \
    --no-build-isolation \
    -e "${SRC_DIR}/python"

  echo "[qwen4-sglang] Installing prebuilt FlashInfer cubin & jit-cache (best effort)..."
  uv pip install --no-config --python "$VENV_PY" --no-deps "flashinfer-cubin==0.7.4" --index-url https://flashinfer.ai/whl || true
  uv pip install --no-config --python "$VENV_PY" --no-deps "flashinfer-jit-cache==0.7.4" --index-url https://flashinfer.ai/whl/cu130 || true
  "${VENV_DIR}/bin/kernels" download "${SRC_DIR}/python" || true

  touch "${VENV_DIR}/.qwen4_sglang_ready"
else
  # shellcheck disable=SC1091
  source "${VENV_DIR}/bin/activate"
fi

PY_BIN="${VENV_DIR}/bin/python"
echo "[qwen4-sglang] Using Python: ${PY_BIN}"

# 2b. Verify Python.h & PyTorch CUDA 13 compatibility (auto-install cuda-compat-13-0 if host driver is older)
if ! "$PY_BIN" -c "import torch; assert torch.cuda.is_available(); x = torch.zeros(1, device='cuda'); print('[qwen4-sglang] CUDA preflight OK:', torch.__version__, 'cuda=', torch.version.cuda, 'dev=', torch.cuda.get_device_name(0), 'val=', x.item())"; then
  echo "[qwen4-sglang] CUDA 13 preflight failed with current driver (${DRIVER_VER}); attempting cuda-compat-13-0..."
  report_state "bootstrapping" "Installing cuda-compat-13-0 for host driver ${DRIVER_VER}"
  apt-get -qq update || true
  apt-get -qq install -y cuda-compat-13-0 || apt-get -qq install -y cuda-compat-13-1 || true
  refresh_cuda_compat_ld
  echo "[qwen4-sglang] LD_LIBRARY_PATH=${LD_LIBRARY_PATH:-}"
  "$PY_BIN" -c "import torch; assert torch.cuda.is_available(); x = torch.zeros(1, device='cuda'); print('[qwen4-sglang] CUDA preflight OK after compat:', torch.__version__, 'cuda=', torch.version.cuda, 'dev=', torch.cuda.get_device_name(0), 'val=', x.item())"
fi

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
      echo "[qwen4-sglang] TUNNEL_URL=${URL}"
      if curl -sf --max-time 2 "http://127.0.0.1:${LOCAL_PORT}/health" >/dev/null 2>&1 && [[ -n "$CF_WORKER_URL" && -n "$CF_INTERNAL_TOKEN" ]]; then
        python3 - "$CF_WORKER_URL" "$CF_INTERNAL_TOKEN" "$GPU_NAME" "$VRAM_MIB" "$MODEL_ALIAS" "$URL" <<'PY' || true
import json, sys, urllib.request
base, token, gpu, vram, model, burl = sys.argv[1:7]
payload = {
    "state": "online",
    "stage": "ready",
    "gpu": gpu,
    "vramMib": int(vram) if vram.isdigit() else 0,
    "model": model,
    "engine": "sglang",
    "backendUrl": burl,
}
req = urllib.request.Request(
    base.rstrip("/") + "/internal/state",
    data=json.dumps(payload).encode(),
    headers={"Content-Type": "application/json", "X-Internal-Token": token, "User-Agent": "colab-gpu-hunter/1.0"},
    method="POST",
)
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
echo "[qwen4-sglang] Initial cloudflared URL: ${INIT_TUN_URL:-pending}"
report_state "bootstrapping" "Downloading & loading ${MODEL_REPO} on SGLang (~5-8 min)" "$INIT_TUN_URL"

# 4. Background announcer: register ONLINE as soon as SGLang /health returns 200
(
  while true; do
    if curl -sf --max-time 2 "http://127.0.0.1:${LOCAL_PORT}/health" >/dev/null 2>&1; then
      TUN_URL="$(cat /tmp/cgh_tunnel_url 2>/dev/null || true)"
      if [[ -n "$TUN_URL" ]]; then
        report_state "online" "ready" "$TUN_URL"
        echo "[qwen4-sglang] Registered ONLINE with Worker (${TUN_URL})"
        break
      fi
    fi
    sleep 3
  done
) &
ANNOUNCE_PID=$!

cleanup() {
  kill "$ANNOUNCE_PID" "$TUN_LOOP_PID" "${SGLANG_PID:-}" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

# 5. Build SGLang launch_server command from official Qwen4-35B-A3B FP8+MTP cookbook
export HF_HUB_ENABLE_HF_TRANSFER=1

ARCH_ARGS=()
CC_MAJOR="${COMPUTE_CAP%%.*}"
if [[ "${CC_MAJOR:-0}" -ge 9 ]]; then
  ARCH_ARGS+=(
    --qsa-indexer-dtype fp8_e4m3
    --linear-attn-prefill-backend flashinfer
    --linear-attn-decode-backend flashinfer
    --mamba-ssm-dtype bfloat16
  )
  if [[ "${CC_MAJOR:-0}" -eq 9 ]]; then
    # Hopper (H100/H200 SM90) official recipe requires triton verify backend for GDN + MTP
    ARCH_ARGS+=(--linear-attn-verify-backend triton)
  fi
else
  # Ampere (A100 SM80) fallback
  ARCH_ARGS+=(
    --linear-attn-prefill-backend triton
    --linear-attn-decode-backend triton
    --mamba-ssm-dtype bfloat16
  )
fi

SGLANG_CMD=(
  "$PY_BIN" -m sglang.launch_server
  --model-path "$MODEL_REPO"
  --served-model-name "$MODEL_ALIAS"
  --trust-remote-code
  --tp 1
  "${ARCH_ARGS[@]}"
  --speculative-algorithm NEXTN
  --speculative-num-steps 3
  --speculative-eagle-topk 1
  --speculative-num-draft-tokens 4
  --reasoning-parser auto
  --tool-call-parser auto
  --host 127.0.0.1
  --port "$LOCAL_PORT"
)

if [[ -n "$SGLANG_MEM_FRACTION" ]]; then
  SGLANG_CMD+=(--mem-fraction-static "$SGLANG_MEM_FRACTION")
fi

if [[ -n "$API_KEY" ]]; then
  SGLANG_CMD+=(--api-key "$API_KEY")
fi

if [[ -n "$SGLANG_EXTRA_ARGS" ]]; then
  # shellcheck disable=SC2206
  EXTRA_ARR=($SGLANG_EXTRA_ARGS)
  SGLANG_CMD+=("${EXTRA_ARR[@]}")
fi

# Launch from /tmp so no local sglang/ checkout shadows the installed package
cd /tmp
echo "[qwen4-sglang] Launching: ${SGLANG_CMD[*]}"
"${SGLANG_CMD[@]}" &
SGLANG_PID=$!
wait "$SGLANG_PID"
