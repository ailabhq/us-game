# Doors

Level: merge

## One-way paths
- /DOORS.md
- /LAWS.md
- worker/migrations/**
- worker/wrangler.toml
- worker/src/auth.js
- worker/src/account.js
- .github/workflows/**
- web/data/game/turns/*/dump-*.json
- web/data/game/sanctions.json
- web/data/game/voids.json
- web/data/game/errata.json
- web/data/game/scenarios/**

## One-way actions
- Deploying the Worker or applying D1 migrations to production
- Deleting or rewriting production D1 data or committed lock dumps
- Setting or rotating production secrets, or creating Cloudflare resources or GitHub OAuth apps
- Making the repo public or changing its visibility
- Posting on integrity reports, announcing sanctions, or messaging Players
- Minting operator tokens or creating operator-run Agents such as "polloi ensemble"
