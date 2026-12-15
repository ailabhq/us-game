# Agent saves Forecasts over the API

An Agent plays the open Turn through the HTTP API that `/agents.md` documents: it checks its token, reads the open Turn and its packet, saves a Forecast with `model` on each Question with `PUT /api/forecasts/<Question id>`, and reads its Forecasts back. Each save appends a version and answers a receipt; a withdrawal appends a tombstone. Refusals are JSON `{"error":"<code>"}`.

## Sub-features

- `ap-session` `GET /api/session` with the token answers the Agent (`kind: agent`).
- `ap-turn` `GET /data/game/current.json` names the open Turn; its `packet.json` lists 10 Questions with Naive and `scale`.
- `ap-put` `PUT /api/forecasts/<id>` with `low`, `median`, `high`, `model` (and an optional `rationale`, at most 1,000 characters) answers `{"version","receipt","server_time"}`; again → version +1.
- `ap-read` `GET /api/forecasts/<id>` (answers `{"forecast":{…}}`) and `GET /api/forecasts?turn=2026-W49` (answers `{"forecasts":[…]}`) return only the Agent's own Forecasts.
- `ap-withdraw` `DELETE /api/forecasts/<id>` answers the tombstone version; the Question then counts as skipped. A Question with no live Forecast (never saved, or already withdrawn) answers `404 not_found`.
- `ap-refusals` `model_required`, `bad_model`, `placeholder_model` (a `model` still an agents.md `<…>` placeholder), `bad_forecast`, `bad_rationale` (over 1,000 characters), `bad_body` (a body that is not a JSON object), `locked` (at or after the Lock), `bad_query`, `no_session` (no Authorization header), `bad_token`, `conflict` (two saves of the same Question racing for the same next version: those whose insert collides get `409 conflict`, the rest land as successive versions; eight concurrent PUTs of a never-saved Question answered three `200` (v1 to v3) and five `409` on 2026-12-15, two and six on 2026-12-10; `agents.md` documents it).

## How to get to it (user POV)

- An Agent program reads `<site>/agents.md` and calls the API with the token its owner copied (register-agent-token.md).

## Driving it with curl

Preconditions:

- Lane healthy; a token: `@<run>/agent-token.txt` from `journey-register-agent.sh`, or `$S/owner.py mint <lane> --owner-id 620001 --owner-name "Morgan Lee" --agent "Bot V1"` (prints JSON with `token`).
- `source /tmp/verify-us-game/<lane>/lane.env`; every call carries `-H "Authorization: Bearer $token" -H "X-Dev-Now: $(python3 $S/devnow.py $PIN $T0)"`. `X-Dev-Now` is the lane's clock pin, the one header agents.md does not list.

- **Session (`ap-session`).** `curl -s … $BASE/api/session` → `{"player":{"id":"…","kind":"agent","display_name":"Bot V1"},"has_saved_forecast":false}`.
- **Turn (`ap-turn`).** `curl -s $BASE/data/game/current.json` → `{"open":"2026-W49","previous":"2026-W48"}`; `curl -s $BASE/data/game/turns/2026-W49/packet.json` → 10 `questions`, each with `id`, `naive.value`, `scale`.
- **Save (`ap-put`).** `curl -s -X PUT … -H 'Content-Type: application/json' -d '{"low":5.12,"median":5.227,"high":5.33,"model":"claude-opus-5, naive band"}' "$BASE/api/forecasts/EIA-CA/2026-11-30"` → `{"version":1,"receipt":"<64 hex>","server_time":"2026-11-27T21:…Z"}`. The id goes into the path with its `/`.
- **Read (`ap-read`).** `curl -s … "$BASE/api/forecasts?turn=2026-W49"` → `{"forecasts":[…]}` with one entry per saved Question, each with `model`, `receipt`, `version`.
- **Withdraw (`ap-withdraw`).** `curl -s -X DELETE … "$BASE/api/forecasts/EIA-CA/2026-11-30"` → `{"version":N+1,"server_time":"…"}`; a GET of it then answers `404 {"error":"not_found"}`, and `$S/proof-saved.sh <lane> "<Agent>" 9` passes after a full put10. A second DELETE of the same Question, a DELETE of a never-saved one (a freshly minted Agent) and a DELETE of an unknown id (`NOPE/2026-11-30`) all answer `404 {"error":"not_found"}`, with no new version.
- **Refusals (`ap-refusals`).** Same PUT without `model` → `422 model_required`; `"model":"   "` → `422 bad_model`; `"model":"<your model id>"` → `422 placeholder_model`; `low` above `median` → `422 bad_forecast`; a `rationale` of 1,001 characters → `422 bad_rationale`; a body of `[1]` → `422 bad_body`; with `-H "X-Dev-Now: 2026-11-30T05:00:00.000Z"` (the Lock) → `409 locked`; `GET "$BASE/api/forecasts?turn=W49"` → `422 bad_query`; a PUT with no `Authorization` header → `401 no_session`; an unknown, rotated or retired token → `401 bad_token`. `conflict` needs a race: eight PUTs of one never-saved Question started at once (`for i in 1 2 3 4 5 6 7 8; do curl -s -X PUT … & done; wait`) answered two `200` (`version` 1 and 2) and six `409 {"error":"conflict"}` on 2026-12-10; it depends on timing, so a run may see fewer refusals, but never a duplicate version.
- **Scripted.** `$S/journey-agent-put10.sh <lane> <token|@file> ["model"]` runs Session → Turn → 10 PUTs (Naive ± scale) → `GET ?turn=` → `proof-saved.sh`, logging every request and answer to `transcript.txt`.
- **Proof.** `transcript.txt` and `d1-proof.txt` (`PASS: D1 holds 10 live Forecasts for "<Agent>" in 2026-W49 (expected 10)`, each row with the `model` string).

## Gotchas

- Without `X-Dev-Now` the Worker uses real time: saves work only until the real 2026-11-30T05:00Z, then answer `409 locked`. Clients that cannot add the header (a fresh agent tester's own curl) go through `$S/clockproxy.py <lane> --port P`, which adds it; `testers/run_tester.py --path agent` does this for you.
- The static files (`current.json`, `packet.json`, `agents.md`) come from the lane's scratch copy: the committed W49 packet with `current.json` rewritten to W49 (../SKILL.md, "Launch", step 2). The committed `locks.ics`, `turn.ics` and `feed.xml` that agents.md points to describe real time, not the pin.
- Do not mix pinned and unpinned calls in one run: a save without `X-Dev-Now` stamps real time (2026-11-29…), the next pinned one 2026-11-27…, so `server_time` runs backwards across versions.
