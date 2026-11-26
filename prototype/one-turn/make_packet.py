"""PROTOTYPE, throwaway. Writes a hand-shaped, synthetic Turn packet for the one-turn UI prototype.

Every number here is invented (seeded noise around plausible levels); nothing is fetched. What is real is the
shape: Questions, Releases, Naive / Spread / scale computed by the rules in "Forecast format and scoring rule"
(fnefh/us-game#5), and a fake future (Prints, other Players' Forecasts, prior League) the prototype's sim clock
reveals. Run: python3 prototype/one-turn/make_packet.py
"""
import json
import math
import random
from datetime import date, timedelta
from pathlib import Path

OUT = Path(__file__).parent / "web" / "data" / "game"
TURN = "2026-W49"
rng = random.Random(49)

RELEASES = [
    {"id": "eia-gas-2026-12-01", "source": "eia_gas", "name": "EIA weekly retail gasoline", "day": "Tue",
     "scheduled": "2026-12-01T15:00:00Z", "emoji": "⛽"},
    {"id": "bls-metro-2026-12-02", "source": "bls_laus", "name": "BLS Metropolitan Area Employment and Unemployment",
     "day": "Wed", "scheduled": "2026-12-02T15:00:00Z", "emoji": "💼"},
    {"id": "dol-claims-2026-12-03", "source": "dol_claims", "name": "DOL weekly UI claims (state advance)",
     "day": "Thu", "scheduled": "2026-12-03T13:30:00Z", "emoji": "📨"},
]


def weeks(end: date, n: int):
    return [end - timedelta(weeks=n - 1 - k) for k in range(n)]


def months(end_y: int, end_m: int, n: int):
    out = []
    y, m = end_y, end_m
    for _ in range(n):
        out.append((y, m))
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return out[::-1]


def gas_history(level: float, n=156):
    """Weekly $/gal: mean-reverting walk with a summer bump."""
    days = weeks(date(2026, 11, 23), n)
    v, out = level, []
    for d in days:
        season = 0.12 * math.sin((d.timetuple().tm_yday - 80) / 365 * 2 * math.pi)
        v += 0.25 * (level + season - v) + rng.gauss(0, 0.035)
        out.append([d.isoformat(), round(v, 3)])
    return out


def laus_history(level: float, n=60):
    """Monthly NSA unemployment rate (%): trend + seasonal shape; Oct 2025 missing (2025 lapse, footnote X)."""
    shape = {1: 0.45, 2: 0.35, 3: 0.1, 4: -0.25, 5: -0.2, 6: 0.3, 7: 0.35, 8: 0.15, 9: -0.15, 10: -0.25, 11: -0.3, 12: -0.35}
    out, v = [], level - 0.4
    for (y, m) in months(2026, 9, n):
        v += 0.4 / n + rng.gauss(0, 0.05)
        val = None if (y, m) == (2025, 10) else round(v + shape[m] + rng.gauss(0, 0.06), 1)
        out.append([f"{y}-{m:02d}", val])
    return out


def claims_history(level: int, auto=False, n=156):
    """Weekly NSA initial claims (count, week ending Saturday): January spike, Thanksgiving dip, July retooling."""
    days = weeks(date(2026, 11, 21), n)
    out = []
    for d in days:
        wk = d.isocalendar()[1]
        f = 1.0
        if wk in (1, 2):
            f = 2.1 if wk == 1 else 1.6
        elif wk == 3:
            f = 1.3
        elif wk in (27, 28) and auto:
            f = 1.9
        elif wk in (27, 28):
            f = 1.15
        elif d.month == 11 and 24 <= d.day <= 30:  # the week that holds Thanksgiving
            f = 0.82
        elif wk >= 50:
            f = 1.35
        out.append([d.isoformat(), int(round(level * f * (1 + rng.gauss(0, 0.06)) / 10) * 10)])
    return out


def naive_at(hist, k, nsa, lag):
    """Naive's forecast for period k from what was published before it (#5): latest value, plus last year's change
    for the same period when not seasonally adjusted. `lag` = periods per year. Falls back two years when last
    year's pair is missing (PROTOTYPE stand-in: #5 does not say what to do; flagged in the ticket)."""
    vals = [v for _, v in hist]
    last = next((j for j in range(k - 1, -1, -1) if vals[j] is not None), None)
    if last is None:
        return None, None
    base = vals[last]
    if not nsa:
        return base, "latest value"
    for years in (1, 2):
        a, b = k - years * lag, last - years * lag
        if a >= 0 and b >= 0 and vals[a] is not None and vals[b] is not None:
            note = "latest + same-period change a year ago" if years == 1 else \
                "latest + same-period change two years ago (last year's period is missing)"
            return base + (vals[a] - vals[b]), note
    return base, "latest value (no seasonal pair)"


def baselines(hist, nsa, lag, decimals):
    """Naive for the next period, plus Spread and scale from Naive's misses over the last 36 periods (#5)."""
    misses = []
    for k in range(len(hist) - 36, len(hist)):
        y = hist[k][1]
        f, _ = naive_at(hist, k, nsa, lag)
        if y is not None and f is not None:
            misses.append(y - f)
    nxt, rule = naive_at(hist + [[None, None]], len(hist), nsa, lag)
    misses.sort()
    q = lambda p: misses[min(len(misses) - 1, max(0, int(round(p * (len(misses) - 1)))))]
    unit = 10 ** -decimals
    scale = max(unit, sum(abs(m) for m in misses) / len(misses))
    r = lambda x: round(x, decimals) if decimals else int(round(x))
    return {
        "naive": {"value": r(nxt), "rule": rule},
        "spread": {"low": r(nxt + q(0.1)), "median": r(nxt), "high": r(nxt + q(0.9))},
        "scale": round(scale, decimals + 2),
    }


SPECS = [
    # (id, release, kind, place id, place name, history fn, nsa, lag, decimals, unit, period, period label, print offset in scales)
    ("gas-den", 0, "city", "19740", "Denver", lambda: gas_history(2.86), False, 52, 3, "$/gal", "2026-11-30", "week of Nov 30", 0.6),
    ("gas-hou", 0, "city", "26420", "Houston", lambda: gas_history(2.58), False, 52, 3, "$/gal", "2026-11-30", "week of Nov 30", -1.9),
    ("gas-sea", 0, "city", "42660", "Seattle", lambda: gas_history(3.97), False, 52, 3, "$/gal", "2026-11-30", "week of Nov 30", 0.2),
    ("ur-cmh", 1, "city", "18140", "Columbus, OH", lambda: laus_history(4.2), True, 12, 1, "%", "2026-10", "October 2026", 0.4),
    ("ur-phx", 1, "city", "38060", "Phoenix", lambda: laus_history(3.9), True, 12, 1, "%", "2026-10", "October 2026", -0.8),
    ("ur-pit", 1, "city", "38300", "Pittsburgh", lambda: laus_history(4.1), True, 12, 1, "%", "2026-10", "October 2026", 1.4),
    ("ur-aus", 1, "city", "12420", "Austin", lambda: laus_history(3.6), True, 12, 1, "%", "2026-10", "October 2026", 0.0),
    ("ic-oh", 2, "state", "OH", "Ohio", lambda: claims_history(8200), True, 52, 0, "claims", "2026-11-28", "week ending Nov 28", -0.5),
    ("ic-tx", 2, "state", "TX", "Texas", lambda: claims_history(15400), True, 52, 0, "claims", "2026-11-28", "week ending Nov 28", 2.6),
    ("ic-mi", 2, "state", "MI", "Michigan", lambda: claims_history(7600, auto=True), True, 52, 0, "claims", "2026-11-28", "week ending Nov 28", 0.9),
]
TITLES = {
    "eia_gas": ("Regular gasoline, retail price", "EMM_EPMR_PTE_{}_DPG"),
    "bls_laus": ("Unemployment rate (not seasonally adjusted)", "LAUMT{}0000000003"),
    "dol_claims": ("Initial UI claims, state advance (NSA)", "ICSA_{}"),
}

questions, prints = [], {}
for (qid, rel, kind, pid, pname, hist_fn, nsa, lag, dec, unit, period, plabel, off) in SPECS:
    hist = hist_fn()
    b = baselines(hist, nsa, lag, dec)
    src = RELEASES[rel]["source"]
    title, idfmt = TITLES[src]
    questions.append({
        "id": qid,
        "release": RELEASES[rel]["id"],
        "series": {"id": idfmt.format(pid), "source": src, "title": title, "unit": unit, "decimals": dec,
                   "seasonally_adjusted": not nsa, "place": {"kind": kind, "id": pid, "name": pname}},
        "period": period, "period_label": plabel,
        "history": hist,
        **b,
    })
    pv = b["naive"]["value"] + off * b["scale"]
    prints[qid] = round(pv, dec) if dec else int(round(pv))

players = [
    {"id": "p_you", "name": "you", "kind": "human"},
    {"id": "p_pk", "name": "pkfore", "kind": "human"},
    {"id": "p_lu", "name": "laborstats_lu", "kind": "human"},
    {"id": "p_nn", "name": "nowcast_nerd", "kind": "human"},
    {"id": "p_opus", "name": "opus-ranger", "kind": "agent", "owner": "p_pk", "model": "claude-opus-5, web search on"},
    {"id": "p_gpt", "name": "gpt-gauge", "kind": "agent", "owner": "p_nn", "model": "gpt-6, no tools"},
    {"id": "p_mmf", "name": "mmf ensemble", "kind": "agent", "owner": "operator", "operator_run": True,
     "model": "mmf: median of 9 estimates, 3 model families"},
    {"id": "b_naive", "name": "Naive", "kind": "baseline"},
    {"id": "b_spread", "name": "Spread", "kind": "baseline"},
]
SKILL = {"p_pk": (0.55, 1.1, 0.1), "p_lu": (0.8, 0.7, 0.3), "p_nn": (0.95, 1.6, 0.0), "p_opus": (0.5, 1.3, 0.0),
         "p_gpt": (0.85, 0.9, 0.0), "p_mmf": (0.65, 1.2, 0.0)}  # (noise in scales, half-width in scales, skip rate)
RATIONALES = {
    ("p_opus", "gas-hou"): "Gulf Coast rack prices fell ~9c over the holiday week per OPIS; retail lags 1–2 weeks.",
    ("p_lu", "ur-pit"): "Two hospital-system layoffs announced in Oct; NSA October usually dips, but not this year.",
    ("p_mmf", "ic-tx"): "Ensemble median; families disagreed on the Thanksgiving dip size.",
}
crowd = {}
for q in questions:
    qid, dec, sc = q["id"], q["series"]["decimals"], q["scale"]
    r = lambda x: round(x, dec) if dec else int(round(x))
    rows = []
    for pid, (noise, half, skip) in SKILL.items():
        if rng.random() < skip:
            continue
        m = prints[qid] + rng.gauss(0, noise) * sc
        h = half * sc * (0.7 + 0.6 * rng.random())
        row = {"player": pid, "low": r(m - h * (0.8 + 0.4 * rng.random())), "median": r(m),
               "high": r(m + h * (0.8 + 0.4 * rng.random()))}
        if (pid, qid) in RATIONALES:
            row["rationale"] = RATIONALES[(pid, qid)]
        rows.append(row)
    crowd[qid] = rows

prior = {"p_pk": (2140, 61), "p_lu": (1310, 44), "p_nn": (-420, 39), "p_opus": (2480, 70), "p_gpt": (610, 70),
         "p_mmf": (1590, 66), "b_naive": (0, 70), "b_spread": (380, 70), "p_you": (0, 0)}

packet = {
    "version": 1, "turn": TURN, "opens_at": "2026-11-23T05:00:00Z", "lock_at": "2026-11-30T05:00:00Z",
    "seed": "prototype-not-a-real-draw", "featured": [],
    "note": "PROTOTYPE: synthetic numbers for a UI prototype; not real data.",
    "releases": RELEASES,
    "questions": questions,
}
sim = {
    "note": "PROTOTYPE ONLY: the future the sim clock reveals (Prints, everyone's Forecasts at Lock, prior League).",
    "prints": prints, "crowd": crowd,
    "prior_league": {pid: {"points": p, "n": n} for pid, (p, n) in prior.items()},
}
(OUT / "turns" / TURN).mkdir(parents=True, exist_ok=True)
(OUT / "turns" / TURN / "packet.json").write_text(json.dumps(packet, indent=1, ensure_ascii=False))
(OUT / "turns" / TURN / "PROTOTYPE-sim.json").write_text(json.dumps(sim, indent=1, ensure_ascii=False))
(OUT / "players.json").write_text(json.dumps({"version": 1, "players": players}, indent=1, ensure_ascii=False))
for q in questions:
    print(f'{q["id"]:8} naive={q["naive"]["value"]!s:>8} spread=[{q["spread"]["low"]}, {q["spread"]["high"]}] '
          f'scale={q["scale"]} print={prints[q["id"]]}  ({q["naive"]["rule"]})')
