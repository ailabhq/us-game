"""scripts/guards.py: what counts as a swallowed error, and how a baseline gates findings."""

import hashlib
import importlib.util
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("guards", Path(__file__).resolve().parent.parent / "scripts" / "guards.py")
guards = importlib.util.module_from_spec(spec)
sys.modules["guards"] = guards
spec.loader.exec_module(guards)


class SwallowedErrors(unittest.TestCase):
    def shapes(self, src):
        return [shape for _, shape in guards.swallowed_in(src)]

    def test_silent_handlers_are_found(self):
        src = "a().catch(() => null);\nb().catch((e) => ({}));\ntry { x(); } catch {\n}\ntry { y(); } catch (e) {}\n"
        self.assertEqual(
            [line for line, _ in guards.swallowed_in(src)],
            [1, 2, 3, 5],
        )

    def test_handlers_that_do_something_or_say_why_pass(self):
        src = (
            'a().catch((err) => console.warn("a did not load", err));\n'
            "try { x(); } catch { /* private mode */ }\n"
            "try { y(); } catch (e) { return fallback; }\n"
        )
        self.assertEqual(self.shapes(src), [])


class CronWeekdays(unittest.TestCase):
    toml = '[triggers]\ncrons = [\n  "*/5 4-6 * * {day}",\n  "0 12 * * *",\n]\n'
    yaml = "on:\n  schedule:\n    - cron: \"5 4-12 * * {day}\"\n    - cron: '35 * * * *'\n    - cron: 7 0 * * {day} # note\n"

    def test_a_numeric_weekday_is_found_in_both_file_kinds_with_its_line(self):
        self.assertEqual(guards.numeric_weekdays_in(self.toml.format(day="1"), "worker/wrangler.toml"),
                         [(3, "*/5 4-6 * * 1")])
        self.assertEqual(guards.numeric_weekdays_in(self.yaml.format(day="1"), ".github/workflows/x.yml"),
                         [(3, "5 4-12 * * 1"), (5, "7 0 * * 1")])

    def test_ranges_lists_and_steps_of_numbers_are_found_too(self):
        for day in ("1-5", "1,3", "*/2", "7"):
            self.assertEqual(len(guards.numeric_weekdays_in(self.toml.format(day=day), "wrangler.toml")), 1, day)

    def test_named_weekdays_and_a_star_pass(self):
        for day in ("MON", "MON-FRI", "SUN,WED", "*"):
            self.assertEqual(guards.numeric_weekdays_in(self.toml.format(day=day), "wrangler.toml"), [], day)
            self.assertEqual(guards.numeric_weekdays_in(self.yaml.format(day=day), "x.yml"), [], day)

    def test_a_new_numeric_weekday_fails_the_ratchet_and_the_checked_in_crons_pass(self):
        scan = guards.Scan()
        scan.add("worker/wrangler.toml | numeric weekday", "worker/wrangler.toml:3", "cron `*/5 4-6 * * 1`")
        fails, _ = guards.judge("cron-weekdays", scan, {"cron-weekdays": {}})
        self.assertIn("FAIL cron-weekdays  worker/wrangler.toml:3", fails[0])
        self.assertEqual(guards.judge("cron-weekdays", guards.scan_cron_weekdays(), guards.load_baseline())[0], [])
        self.assertNotIn("worker/wrangler.toml | numeric weekday", guards.scan_cron_weekdays().found)


class KeepInSync(unittest.TestCase):
    def lines(self, src):
        return [line for line, _ in guards.synced_in(src)]

    def test_a_comment_that_ties_one_file_to_another_is_found(self):
        src = (
            "// Mirrors pipeline/core/hexgrid.py, keep the two in sync.\n"
            "// A copy of the table in game/feeds.py.\n"
            "# the same labels as in web/js/ext/predict/data.js\n"
            "// these must match the Worker's list\n"
            "// Keep in step with the pipeline\n"
        )
        self.assertEqual(self.lines(src), [1, 2, 3, 4, 5])

    def test_ordinary_uses_of_the_same_words_pass(self):
        src = (
            "// Sprites are never mirrored: the light comes from the upper left.\n"
            "// Both keep the output the same, within two levels.\n"
            "// A copy of Naive counts as no Forecast.\n"
            "// Same as before, but faster.\n"
            "const synced = true; // the clock is in the same place\n"
        )
        self.assertEqual(self.lines(src), [])

    def test_any_finding_fails_with_its_location_and_the_fix(self):
        scan = guards.Scan()
        scan.add("web/js/a.js | // keep in sync", "web/js/a.js:1", "// keep in sync")
        fails, _ = guards.judge("keep-in-sync", scan, {})
        self.assertIn("FAIL keep-in-sync  web/js/a.js:1", fails[0])
        self.assertTrue(fails[-1].lstrip().startswith("fix:"))

    def test_the_checked_in_code_has_none(self):
        self.assertEqual(guards.scan_sync().found, {})


class TwoClocks(unittest.TestCase):
    # createCameraEvents in web/js/app/hit.js as of aa84a48d (garden finding g-26b1d6).
    CAMERA = """\
export function createCameraEvents({ cam, w, events }) {
  let camEmitAt = 0, camTimer = 0;
  return function emitCamera() {
    const now = performance.now();
    const fire = () => {
      camEmitAt = performance.now();
      camTimer = 0;
      events.emit("camera", { x: cam.x, y: cam.y, scale: cam.scale, Rpx: w.grid.R * cam.scale, moving: cam.moving });
    };
    if (now - camEmitAt >= 100) {
      clearTimeout(camTimer);
      fire();
    } else if (!camTimer) camTimer = setTimeout(fire, 100 - (now - camEmitAt));
    if (!cam.moving) {
      clearTimeout(camTimer);
      camTimer = setTimeout(fire, 120); // trailing event with the settled view
    }
  };
}
"""
    # The pointerup handler in web/js/app/input.js before #91 (8e7142bb^), trimmed to the double-tap decision.
    DOUBLE_TAP = """\
  canvas.addEventListener("pointerup", (e) => {
    if (!wasTap) return;
    const mx = e.clientX, my = e.clientY;
    const now = performance.now();
    if (lastTap && now - lastTap.t < DOUBLE_MS && Math.hypot(mx - lastTap.x, my - lastTap.y) < 12) {
      // Double click / double tap: zoom in, never select.
      clearTimeout(pendingTap);
      lastTap = null;
      cam.zoomBy(mx, my, 2);
      return;
    }
    lastTap = { t: now, x: mx, y: my };
    clearTimeout(pendingTap);
    pendingTap = setTimeout(() => {
      session.select(cell);
    }, DOUBLE_MS);
  });
"""

    def shapes(self, src):
        return guards.two_clocks_in(src)

    def test_both_past_mistakes_are_found_with_their_line(self):
        self.assertEqual(self.shapes(self.CAMERA), [(10, "now - camEmitAt >=")])
        self.assertEqual(self.shapes(self.DOUBLE_TAP), [(5, "now - lastTap.t <")])

    def test_a_clock_decision_whose_own_function_waits_on_no_timer_passes(self):
        src = (
            "export function install(app) {\n"
            "  let rz = 0, failedAt = -Infinity;\n"
            '  addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(dock, 150); });\n'
            "  const want = (Rpx) => {\n"
            "    if (performance.now() - failedAt < RETRY_MS) return;\n"
            "    load().catch(() => { failedAt = performance.now(); });\n"
            "  };\n"
            "}\n"
        )
        self.assertEqual(self.shapes(src), [])

    def test_a_property_that_shares_a_clock_alias_name_passes(self):
        src = (
            "const now = performance.now();\n"
            "function boot(settings) {\n"
            "  if (settings.now > 0) setTimeout(start, 50);\n"
            "}\n"
        )
        self.assertEqual(self.shapes(src), [])

    def test_a_field_alias_is_read_as_this_dot_name_and_no_other_object_matches(self):
        head = "class Tap {\n  start = Date.now();\n  wait(other) {\n"
        tail = "    setTimeout(go, 50);\n  }\n}\n"
        self.assertEqual(self.shapes(head + "    if (other.start > 0) go();\n" + tail), [])
        self.assertEqual(self.shapes(head + "    if (this.start > 0) go();\n" + tail), [(4, "this.start >")])

    def test_a_local_alias_is_not_read_as_this_dot_name(self):
        src = (
            "const now = performance.now();\n"
            "function boot() {\n"
            "  if (this.now > 0) setTimeout(start, 50);\n"
            "}\n"
        )
        self.assertEqual(self.shapes(src), [])

    def test_a_property_alias_matches_only_its_own_access_path(self):
        def src(read):
            return (
                "function tap(other) {\n"
                "  this.lastTap = Date.now();\n"
                f"  if ({read}) setTimeout(go, 50);\n"
                "}\n"
            )
        self.assertEqual(self.shapes(src("Date.now() - this.lastTap < 300")), [(3, "Date.now() - this.lastTap <")])
        self.assertEqual(self.shapes(src("this.lastTap + 1 > 5")), [(3, "this.lastTap + 1 >")])
        self.assertEqual(self.shapes(src("other.lastTap > 5")), [])
        self.assertEqual(self.shapes(src("lastTap > 5")), [])

    def test_a_bare_alias_read_still_fails(self):
        src = (
            "const now = performance.now();\n"
            "function check(last) {\n"
            "  if (now - last < 300) setTimeout(go, 50);\n"
            "}\n"
        )
        self.assertEqual(self.shapes(src), [(3, "now - last <")])

    def test_a_timed_measurement_a_timer_only_window_and_words_in_text_pass(self):
        src = (
            "function frame() {\n"
            "  const t0 = performance.now();\n"
            "  record(perf.frame, performance.now() - t0);\n"
            "  if (!timer) timer = setTimeout(() => { timer = 0; draw(); }, 33);\n"
            "  // performance.now() - last < 100 would be wrong here\n"
            '  const note = `Date.now() > ${limit}`, re = /now() < x/;\n'
            "}\n"
        )
        self.assertEqual(self.shapes(src), [])

    def test_a_finding_fails_even_with_a_baseline_entry(self):
        scan = guards.Scan()
        scan.add("web/js/a.js | now - at >=", "web/js/a.js:6", "`now - at >=` reads the clock")
        fails, _ = guards.judge("two-clocks", scan, {"two-clocks": {"web/js/a.js | now - at >=": 1}})
        self.assertTrue(fails[0].startswith("FAIL two-clocks  web/js/a.js:6"))
        self.assertTrue(fails[-1].lstrip().startswith("fix:"))

    def test_the_checked_in_code_has_none(self):
        self.assertEqual(guards.scan_two_clocks().found, {})


class Ratchet(unittest.TestCase):
    def scan(self, key, count, where="web/js/a.js:3"):
        s = guards.Scan()
        s.add(key, where, "unused export `f`", count)
        return s

    def test_a_finding_beyond_the_baseline_fails_with_rule_location_and_fix(self):
        fails, _ = guards.judge("dead-code", self.scan("web/js/a.js#f", 1), {"dead-code": {}})
        self.assertIn("FAIL dead-code  web/js/a.js:3", fails[0])
        self.assertTrue(fails[-1].lstrip().startswith("fix:"))

    def test_baselined_debt_passes_and_a_vanished_entry_only_warns(self):
        baseline = {"dead-code": {"web/js/a.js#f": 1, "web/js/gone.js#g": 1}}
        fails, warns = guards.judge("dead-code", self.scan("web/js/a.js#f", 1), baseline)
        self.assertEqual(fails, [])
        self.assertEqual(len(warns), 1)
        self.assertIn("web/js/gone.js#g", warns[0])

    def test_a_baselined_key_that_grows_fails(self):
        fails, _ = guards.judge("copies", self.scan("a.js <> b.js", 12), {"copies": {"a.js <> b.js": 8}})
        self.assertTrue(fails)

    def test_file_size_uses_its_own_budget_else_the_default_ceiling(self):
        baseline = {"file-size": {"default": 100, "files": {"big.js": 50}}}
        scan = guards.Scan()
        scan.add("big.js", "big.js:1", "", 51)
        scan.add("other.js", "other.js:1", "", 100)
        scan.add("huge.js", "huge.js:1", "", 101)
        fails, warns = guards.judge("file-size", scan, baseline)
        self.assertEqual([f.split()[2] for f in fails if f.startswith("FAIL")], ["big.js:1", "huge.js:1"])
        self.assertEqual(warns, [])

    def test_a_shrunk_budget_warns_to_lower_it(self):
        baseline = {"file-size": {"default": 100, "files": {"big.js": 50}}}
        scan = guards.Scan()
        scan.add("big.js", "big.js:1", "", 40)
        fails, warns = guards.judge("file-size", scan, baseline)
        self.assertEqual(fails, [])
        self.assertIn("from 50 to 40", warns[0])
        self.assertEqual(guards.pruned("file-size", scan, baseline)["files"], {"big.js": 40})


class OwnedRules(unittest.TestCase):
    """A rule with one home fails when it is written out again, and passes when the home is called."""

    def found(self, files):
        return guards.scan_owned(files=files).found

    def test_a_range_check_written_beside_verdict_fails_and_a_call_to_it_passes(self):
        bad = "const caught = entry.low <= hit.row.print && hit.row.print <= entry.high;\n"
        good = 'const caught = verdict(entry, hit.row.print) === "caught";\n'
        self.assertEqual(self.found({"worker/src/pages.js": bad}), {"worker/src/pages.js | range-verdict": 2})
        self.assertEqual(self.found({"worker/src/pages.js": good}), {})

    def test_the_owner_may_write_its_own_rule(self):
        own = 'export const verdict = (f, print) => (print < f.low ? "below" : print > f.high ? "above" : "caught");\n'
        self.assertEqual(self.found({"web/js/ext/predict/results.js": own}), {})
        self.assertEqual(self.found({"web/js/ext/cityView/districts.js": own}), {"web/js/ext/cityView/districts.js | range-verdict": 2})

    def test_a_sign_picked_by_hand_for_a_percent_fails_and_signedPct_passes(self):
        bad = 'const signed = (x) => (x == null ? "\u2013" : `${x >= 0 ? "+" : "\u2212"}${Math.abs(x * 100).toFixed(1)}%`);\n'
        good = 'import { signedPct } from "../../format.js";\nconst growth = signedPct(c.growth);\n'
        self.assertEqual(self.found({"web/js/ext/cityView/districts.js": bad}), {"web/js/ext/cityView/districts.js | signed-percent": 1})
        self.assertEqual(self.found({"web/js/ext/cityView/districts.js": good}), {})

    def test_a_test_that_saves_and_restores_a_global_by_hand_fails_and_swapGlobals_passes(self):
        bad = (
            'const had = Object.getOwnPropertyDescriptor(globalThis, "location");\n'
            'Object.defineProperty(globalThis, "location", { value: loc, configurable: true });\n'
            "delete globalThis.document;\n"
            "globalThis.history = { state: null };\n"
        )
        good = 'const set = swapGlobals(["location"]);\nset("location", loc);\n'
        self.assertEqual(self.found({"web/js/ext/predict/x.test.js": bad}), {"web/js/ext/predict/x.test.js | test-globals": 4})
        self.assertEqual(self.found({"web/js/ext/predict/x.test.js": good}), {})

    def test_a_rule_for_tests_leaves_production_alone_and_a_rule_for_production_leaves_tests_alone(self):
        self.assertEqual(self.found({"web/js/app/boot.js": "globalThis.location = home;\n"}), {})
        bad = "const caught = e.low <= row.print;\n"
        self.assertEqual(self.found({"web/js/ext/predict/x.test.js": bad, "web/js/ext/predict/testkit.js": bad}), {})

    def test_a_finding_beyond_the_baseline_fails_and_names_the_owner(self):
        scan = guards.scan_owned(files={"worker/src/pages.js": "ok = e.low <= print;\n"})
        fails, _ = guards.judge("owned-rules", scan, {"owned-rules": {}})
        self.assertIn("FAIL owned-rules  worker/src/pages.js:1", fails[0])
        self.assertIn("verdict", fails[0])


@unittest.skipUnless(shutil.which("npx"), "jscpd runs through npx")
class CopiesSeeTestsAndShortBlocks(unittest.TestCase):
    BLOCK = "  const a = open(1);\n  const b = read(a, 2);\n  const c = join(b, a, 3);\n  check(c, a, b, 4);\n  close(a, b, c);\n"

    def scan(self, files):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            for rel, text in files.items():
                path = root / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text)
            return guards.scan_copies(root).found

    def test_a_block_copied_between_two_test_files_is_found(self):
        files = {
            "web/js/a.test.js": f"export function one() {{\n{self.BLOCK}}}\n",
            "web/js/b.test.js": f"export function two() {{\n{self.BLOCK}}}\n",
        }
        self.assertEqual(list(self.scan(files)), ["web/js/a.test.js <> web/js/b.test.js"])

    def test_a_copy_one_line_under_the_old_floor_is_found_and_two_different_files_are_not(self):
        four = (
            "  const total = add(alpha, beta, gamma) + mul(delta, epsilon, zeta) - div(eta, theta);\n"
            "  const mean = total / count(alpha, beta) + spread(gamma, delta, epsilon) * scale(zeta);\n"
            "  const rest = mean % limit(eta, theta, iota) + clamp(kappa, lambda, mu) - floor(nu, xi);\n"
            "  return finish(total, mean, rest, omicron, pi, rho, sigma);\n"
        )
        self.assertEqual(len(four.splitlines()), guards.COPY_MIN_LINES)
        copied = {f"web/js/{n}.js": f"export function {n}() {{\n{four}}}\n" for n in ("a", "b")}
        self.assertEqual(list(self.scan(copied)), ["web/js/a.js <> web/js/b.js"])
        distinct = {
            "web/js/a.js": "export const a = (x) => x + 1;\n",
            "web/js/b.js": "export const b = (y) => `${y} and more`;\n",
        }
        self.assertEqual(self.scan(distinct), {})


@unittest.skipUnless(shutil.which("npx"), "knip runs through npx")
class DeadCodeSeesTheExtensions(unittest.TestCase):
    def test_exports_behind_the_extension_loader_are_checked_and_a_stray_file_is_flagged(self):
        files = {
            "package.json": "{}",
            "web/js/main.js": 'import { installExtensions } from "./ext/index.js";\ninstallExtensions();\n',
            "web/js/ext/index.js": 'const MODULES = ["./foo/index.js"];\nexport const installExtensions = () => MODULES.map((spec) => import(spec));\n',
            "web/js/ext/foo/index.js": 'import { used } from "./helper.js";\nexport const install = () => used();\n',
            "web/js/ext/foo/helper.js": "export const used = () => 1;\nexport const unusedHelper = () => 2;\n",
            "web/js/ext/loose/other.js": "export const orphan = 1;\n",
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            for rel, text in files.items():
                path = root / rel
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text)
            found = guards.scan_knip(guards.KNIP_WEB, root).found
        self.assertEqual(
            sorted(found),
            ["web/js/ext/foo/helper.js#unusedHelper", f"web/js/ext/loose/other.js | {guards.UNREACHABLE}"],
        )

    def test_every_production_file_in_web_js_is_reachable_at_head(self):
        unreachable = [k for k in guards.scan_knip(guards.KNIP_WEB).found if k.endswith(f" | {guards.UNREACHABLE}")]
        self.assertEqual(unreachable, [])

    def test_unreachable_files_never_enter_a_rebaseline(self):
        scan = guards.Scan()
        scan.add(f"web/js/x.js | {guards.UNREACHABLE}", "web/js/x.js:1", "")
        scan.add("web/js/y.js#f", "web/js/y.js:2", "")
        self.assertEqual(guards.fresh("dead-code", scan, {}), {"web/js/y.js#f": 1})


class DocLinks(unittest.TestCase):
    GOOD = {
        "docs/a.md": "# Title\n\n## Deploy it\n\n## The `GAME_LIVE` switch\n\n## Again\n\n## Again\n\n```sh\n# not a heading\n```\n",
        "README.md": (
            "See [switch](docs/a.md#the-game_live-switch), [twice](docs/a.md#again-1), docs/a.md, "
            'and docs/a.md, "Deploy" or `docs/a.md` "Deploy it".\n'
        ),
        "docs/b.md": "A sibling, [a](a.md#deploy-it), and one from the root, docs/a.md.\n",
        "web/js/x.js": "// served at the site root: agents.md. A URL such as https://example.com/gone.md is not a link.\n",
        "web/agents.md": "# Agents\n",
    }

    def problems(self, texts):
        paths = set(self.GOOD) | set(texts)
        return guards.doc_link_problems({**self.GOOD, **texts}, paths)

    def test_links_that_resolve_pass(self):
        self.assertEqual(guards.doc_link_problems(self.GOOD, set(self.GOOD)), [])

    def test_a_file_relative_import_with_a_query_resolves_and_a_wrong_one_fails(self):
        good = {
            "worker/test/f.test.js": 'import a from "../../web/agents.md?raw";\nimport b from "./local.md?raw";\n',
            "worker/test/local.md": "# Local\n",
        }
        self.assertEqual(self.problems(good), [])
        bad = {"worker/test/g.test.js": 'import a from "../web/agents.md?raw";\nimport b from "../../web/gone.md?raw";\n'}
        self.assertEqual([(p[0], p[1]) for p in self.problems(bad)], [("worker/test/g.test.js", 1), ("worker/test/g.test.js", 2)])

    def test_a_missing_file_a_missing_anchor_and_a_missing_heading_each_fail_at_their_line(self):
        bad = {
            "src/x.js": (
                "// fine: docs/a.md\n"
                "// gone: docs/gone.md\n"
                "// https://example.com/long/url so the next line's offset is not shifted\n"
                "// anchor: docs/a.md#no-such-heading\n"
                '// quoted: docs/a.md, "Core files"\n'
            ),
        }
        found = [(path, line) for path, line, _, _ in self.problems(bad)]
        self.assertEqual(found, [("src/x.js", 2), ("src/x.js", 4), ("src/x.js", 5)])

    def test_a_heading_inside_a_code_fence_is_not_an_anchor(self):
        problems = self.problems({"src/y.js": "// docs/a.md#not-a-heading\n"})
        self.assertEqual([p[0] for p in problems], ["src/y.js"])

    def test_a_bare_name_that_exists_only_in_another_folder_fails(self):
        texts = {"docs/c.md": "Read `b.md` here.\n", "docs/e.md": "Read `f.md` here.\n", "docs/sub/f.md": "# F\n"}
        problems = self.problems(texts)
        self.assertEqual([(p[0], p[3]) for p in problems], [("docs/e.md", "no file `f.md`")])

    def test_the_repo_has_no_broken_doc_link(self):
        self.assertEqual(guards.scan_doc_links().found, {})

    def test_a_baseline_entry_cannot_allow_a_broken_link_or_an_unrecorded_edit(self):
        for rule in ("doc-links", "fork-ledger"):
            scan = guards.Scan()
            scan.add("src/x.js | docs/gone.md", "src/x.js:2", "no file `docs/gone.md`")
            fails, _ = guards.judge(rule, scan, {rule: {"src/x.js | docs/gone.md": 1}})
            self.assertTrue(fails[0].startswith(f"FAIL {rule}  src/x.js:2"))
            self.assertTrue(fails[-1].lstrip().startswith("fix:"))


class ForkLedger(unittest.TestCase):
    FORK = (
        "| Commit | Files | Why | Upstreamable |\n|---|---|---|---|\n"
        "| `fix: b` | `web/b.js`, `web/b2.js` | Changed `web/c.js` too. | Yes |\n"
        "Prose naming `web/d.js` is not a row.\n"
    )

    def test_a_changed_or_deleted_file_without_a_row_is_named_and_a_recorded_one_is_not(self):
        upstream = {"web/a.js": "1", "web/b.js": "2", "web/c.js": "3", "web/d.js": "4", "web/e.js": "5"}
        now = {"web/a.js": "1", "web/b.js": "x", "web/c.js": "y", "web/d.js": None, "web/e.js": "5"}
        self.assertEqual(guards.unrecorded_edits(upstream, now, self.FORK), ["web/c.js", "web/d.js"])

    def test_an_untouched_file_needs_no_row(self):
        self.assertEqual(guards.unrecorded_edits({"web/a.js": "1"}, {"web/a.js": "1"}, ""), [])

    def test_every_edited_usaciv_file_has_a_row_at_head(self):
        self.assertEqual(guards.scan_fork_ledger().found, {})

    @unittest.skipUnless(
        subprocess.run(["git", "cat-file", "-e", "06b0b540^{commit}"], cwd=guards.ROOT, capture_output=True).returncode == 0,
        "the import commit is not in this clone's history",
    )
    def test_the_recorded_hashes_are_those_of_the_import_commit(self):
        recorded = json.loads(guards.USACIV_PATH.read_text())
        commit = recorded["commit"]
        listed = subprocess.run(
            ["git", "show", "--name-only", "--format=", commit], cwd=guards.ROOT, capture_output=True, text=True, check=True
        ).stdout.split()
        self.assertEqual(sorted(listed), sorted(recorded["files"]))
        for path, digest in recorded["files"].items():
            blob = subprocess.run(["git", "show", f"{commit}:{path}"], cwd=guards.ROOT, capture_output=True, check=True).stdout
            self.assertEqual(hashlib.sha256(blob).hexdigest(), digest, path)


if __name__ == "__main__":
    unittest.main()
