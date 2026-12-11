# Cloudflare Worker Gateway + Open-Source Llama Chat UI (`$0` Zero-VPS)

This Worker provides a zero-VPS HTTPS frontend and OpenAI-compatible gateway for `colab-gpu-hunter` + vLLM (`Qwen/Qwen4-35B-A3B-FP8`):

- Serves the open-source [`@ggml-org/llama-chat`](https://www.npmjs.com/package/@ggml-org/llama-chat) static UI via Cloudflare Workers Assets.
- Passcode login gate with HMAC-SHA256 `HttpOnly; Secure; SameSite=Strict` cookies and per-IP brute-force lockout (`429 Too Many Requests`).
- Unauthenticated `/api/status` hides all GPU, model, and activity details (`{"authRequired":true,"authed":false,"locked":true}`); `colab-gpu-hunter` authenticates via `X-Internal-Token`.
- Bridges vLLM OpenAI streaming SSE (`delta.reasoning` + `stream_options.include_usage`) to Llama Chat's `delta.reasoning_content` and live/final `timings` (Prefill/Decode TPS, TTFT, and token counts).
- Bridges Colab's ephemeral `cloudflared` Quick Tunnel URL to a fixed HTTPS domain without any VPS.

## Quick Setup

```bash
cd cf-worker
npm install
npx wrangler login
cp wrangler.example.toml wrangler.toml

# 1. Create KV namespace and fill `account_id` + KV `id` in wrangler.toml
npx wrangler kv namespace create QWEN4_STATE

# 2. Build open-source Llama Chat static bundle
CF_WORKER_URL="https://qwen4-colab-gateway.<your-subdomain>.workers.dev" npm run build:ui

# 3. Deploy Worker & upload secrets
npm run deploy
npx wrangler secret put API_KEY
npx wrangler secret put ACCESS_PASSCODE
npx wrangler secret put INTERNAL_TOKEN
npx wrangler secret put SESSION_SECRET
```
