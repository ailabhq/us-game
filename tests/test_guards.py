"""scripts/guards.py: what counts as a swallowed error, and how a baseline gates findings."""

import importlib.util
import shutil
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


if __name__ == "__main__":
    unittest.main()
