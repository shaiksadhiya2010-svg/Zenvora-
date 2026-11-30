# Zenvora – Speak, learn and become fluent
Zero-dependency Node app (Node >= 22.13): accounts, SQLite database, AI tutor, adaptive quizzes, voice, installable PWA.

## Run locally
    ANTHROPIC_API_KEY=sk-ant-... JWT_SECRET=$(openssl rand -hex 32) node server.js
    npm test            # 17 tests, uses a mock AI, needs no key

## Deploy (Render.com, ~5 minutes)
1. Push this folder to a GitHub repo.
2. Render → New → Web Service → pick the repo → Runtime: Docker.
3. Add a Disk: mount path /data, 1 GB (this keeps the database across restarts; needs a paid instance).
4. Environment: ANTHROPIC_API_KEY, JWT_SECRET (long random string), DATA_DIR=/data.
5. Open the https URL on your Android phone in Chrome → ⋮ → Install app.
(Railway/Fly.io work the same: Docker + a volume at /data + the same env vars.)

Optional: AI_MODEL (default claude-sonnet-5-5). Microphone/PWA install require HTTPS (all hosts above provide it).
