// The browser entry: index.html loads this module. It only starts the page; app/boot.js wires it, and every module it
// wires is importable from Node, which is where the tests run.
import { boot } from "./app/boot.js";
import { showBootError } from "./app/splash.js";

boot().catch(showBootError);
