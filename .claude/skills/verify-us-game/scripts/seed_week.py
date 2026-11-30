#!/usr/bin/env python3
"""seed_week.py <lane> --now ISO: the Players of a post-Lock lane, made through the Worker's own API before the Lock.

Ada (GitHub id 7101) signs in through /auth/dev, takes her name with POST /api/players, saves all of the open Turn's
Questions with her session cookie, as the sheet does, and registers her Agent "Ada Bot" with POST /api/agents. The
Agent saves every Question with its token, `model` and `rationale`, as web/agents.md shows. Grace (GitHub id 7102)
saves only the first Release's Questions, so she has skips. Every request carries X-Dev-Now = --now.

Prints and writes <lane>/week-players.json: {"turn", "players": [{"name", "kind", "github_id", "id", "saved"}]}.
Setup for the post-Lock lane (up.sh --after-lock), not a proof of the sheet's save path (journey-save10.sh proves that).
"""
import argparse
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from http.cookies import SimpleCookie

ap = argparse.ArgumentParser()
ap.add_argument("lane")
ap.add_argument("--now", required=True)
a = ap.parse_args()

env = {}
for line in open(os.path.join(os.environ.get("VUG_ROOT", "/tmp/verify-us-game"), a.lane, "lane.env")):
    k, _, v = line.strip().partition("=")
    if k:
        env[k] = v
base = env["BASE"]
if not re.match(r"^http://127\.0\.0\.1:\d+$", base):
    raise SystemExit(f"refusing: {base} is not a loopback origin")
packet = json.load(open(os.path.join(env["LANE_DIR"], "game", "turns", env["TURN"], "packet.json")))
questions = packet["questions"]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_a, **_k):
        return None


opener = urllib.request.build_opener(NoRedirect)


def call(method, path, body=None, cookie=None, token=None):
    h = {"Origin": base, "X-Dev-Now": a.now}
    if body is not None:
        h["Content-Type"] = "application/json"
    if cookie:
        h["Cookie"] = f"session={cookie}"
    if token:
        h["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(base + path, data=None if body is None else json.dumps(body).encode(), headers=h, method=method)
    try:
        r = opener.open(req, timeout=30)
    except urllib.error.HTTPError as e:
        r = e
    text = r.read().decode()
    if method != "GET" and not 200 <= r.status < 300:
        raise SystemExit(f"{method} {path} -> {r.status} {text}")
    return r, text


def human(github_id, gh_name, display_name):
    r, _ = call("GET", f"/auth/dev?github_id={github_id}&created_at=2016-01-01T00:00:00Z&name={urllib.parse.quote(gh_name)}&return=/")
    cookie = next((SimpleCookie(v)["session"].value for v in r.headers.get_all("Set-Cookie") or [] if "session=" in v), None)
    if not cookie:
        raise SystemExit(f"/auth/dev for {github_id} set no session cookie (status {r.status})")
    _, text = call("POST", "/api/players", {"display_name": display_name}, cookie=cookie)
    return cookie, json.loads(text)["player"]["id"]


def band(q, shift, width):
    n, s = q["naive"]["value"], q["scale"]
    median = n * (1 + shift)
    low, high = median - width * s, median + width * s
    if q["series"].get("non_negative"):
        low = max(0.0, low)
    return {"low": round(low, 6), "median": round(median, 6), "high": round(high, 6)}


def save(qs, body_of, **auth):
    for q in qs:
        call("PUT", f"/api/forecasts/{q['id']}", body_of(q), **auth)
    return len(qs)


players = []
ada_cookie, ada_id = human(7101, "Ada Lovelace", "Ada")
players.append({"name": "Ada", "kind": "human", "github_id": 7101, "id": ada_id,
                "saved": save(questions, lambda q: band(q, 0.04, 0.5), cookie=ada_cookie)})
_, text = call("POST", "/api/agents", {"name": "Ada Bot", "attested": True}, cookie=ada_cookie)
agent = json.loads(text)
players.append({"name": "Ada Bot", "kind": "agent", "github_id": None, "id": agent["agent"]["id"],
                "saved": save(questions, lambda q: {**band(q, 0, 1), "model": "verify-us-game naive band",
                                                    "rationale": "Naive, one scale either side."}, token=agent["token"])})
grace_cookie, grace_id = human(7102, "Grace Hopper", "Grace")
first = questions[0]["release"]["id"]
players.append({"name": "Grace", "kind": "human", "github_id": 7102, "id": grace_id,
                "saved": save([q for q in questions if q["release"]["id"] == first], lambda q: band(q, -0.03, 0.2), cookie=grace_cookie)})

out = {"turn": env["TURN"], "players": players}
with open(os.path.join(env["LANE_DIR"], "week-players.json"), "w") as f:
    json.dump(out, f, indent=1)
print(json.dumps(out))
