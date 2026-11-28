// `node --test web/js/ext/predict/` on Node 22 and later runs the directory as one module, which is this file through
// package.json "main" (before then it would load index.js and pass with no test run). Older Nodes find the
// *.test.js files themselves and never load this one.
import { readdirSync } from "node:fs";

for (const name of readdirSync(import.meta.dirname).filter((f) => f.endsWith(".test.js")).sort()) {
  await import(`./${name}`);
}
