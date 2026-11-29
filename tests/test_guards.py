"""scripts/guards.py: what counts as a swallowed error, and how a baseline gates findings."""

import importlib.util
import sys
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


if __name__ == "__main__":
    unittest.main()
