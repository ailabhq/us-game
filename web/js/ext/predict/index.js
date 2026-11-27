// Prediction game extension: the open Turn on the map. A Turn chip in the top bar opens the Turn sheet, a right-hand
// dock that walks the Questions one at a time. Drafts stay on this device. Data comes from data/game/** (data.js)
// and the Worker API (api.js).
//
// install() only registers hooks. The Turn loads after the extensions event, so the boot path pays for none of it.
import { createApi } from "./api.js";
import { createChip } from "./chip.js";
import { createCoach } from "./coach.js";
import { createData } from "./data.js";
import { createDrafts } from "./drafts.js";
import { createPlace } from "./place.js";
import { answeredIds, createSheet, screenFromHash, screenToHash } from "./sheet.js";

const RECHECK_MS = 5 * 60_000;
const HASH_VIEWS = ["city", "state", "view", "advisor"];

function loadStyles() {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("./predict.css", import.meta.url).href;
  const ready = new Promise((resolve) => {
    link.onload = resolve;
    link.onerror = resolve;
  });
  document.head.appendChild(link);
  return ready;
}

/** localStorage, or an in-memory stand-in when the browser refuses it. */
function deviceStorage() {
  try {
    const s = globalThis.localStorage;
    s.getItem("predict:probe");
    return s;
  } catch {
    const map = new Map();
    return {
      get length() { return map.size; },
      key: (i) => [...map.keys()][i] ?? null,
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, String(v)),
      removeItem: (k) => void map.delete(k),
    };
  }
}

export function install(app) {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  // A link that names a mode, a city or a state keeps its view. Any other landing opens the Turn sheet.
  let want = params.get("turn"); // the Turn view the URL asks for, held until the Turn has loaded
  let landing = want === null && !HASH_VIEWS.some((k) => params.has(k));
  let turn = null; // {model, drafts, sheet, place, saved}
  const styles = loadStyles();
  const storage = deviceStorage();
  const data = createData();
  const api = createApi();
  const coach = createCoach({ storage });
  let button = null;
  let recheck = 0;

  const chip = createChip({
    render(text, state) {
      const label = button?.querySelector(".lbl");
      if (label) label.textContent = text;
      button?.setAttribute("data-state", state);
      turn?.sheet.tick();
      if (state === "locked") watchForNextTurn();
    },
  });

  function paintPressed() {
    button?.setAttribute("aria-pressed", String(!!turn?.sheet.isOpen));
    button?.classList.toggle("active", !!turn?.sheet.isOpen);
  }

  /** The visitor's Drafts and saved Forecasts, one count per Question. */
  const count = () => (turn ? answeredIds(turn.model, turn.drafts, turn.saved).size : 0);

  function applyHash(value) {
    if (!turn) return;
    if (value == null || value === "") {
      turn.sheet.close();
      return;
    }
    turn.sheet.open(screenFromHash(value, turn.model.questions.length) ?? { kind: "q", i: 0 });
  }

  async function start(turnId) {
    const [model] = await Promise.all([data.turn(turnId), styles]);
    const wasOpen = turn?.sheet.isOpen;
    turn?.sheet.close();
    const drafts = createDrafts({ storage, turn: model.turn, lockAt: model.lockAt, now: () => Date.now() });
    const place = createPlace(app, model.questions);
    const sheet = createSheet({
      app, model, drafts, place, coach, api, scenarios: data.hasScenarios, now: () => Date.now(),
      onScreen() {
        paintPressed();
        app.hash.soon();
      },
    });
    turn = { model, drafts, place, sheet, saved: new Map() };
    drafts.subscribe(() => chip.setCount(count()));
    chip.set({ turn: model.turn, lockAt: model.lockAt, count: count(), total: model.questions.length });
    if (want) applyHash(want);
    else if (landing || wasOpen) sheet.open({ kind: "q", i: 0 });
    want = null;
    landing = false;
    loadAccount(turn);
  }

  /** The session and saved Forecasts arrive after the sheet is up. A host with no Worker reads as signed out. */
  async function loadAccount(t) {
    const session = await api.session();
    const forecasts = session.player ? await api.forecasts(t.model.turn) : [];
    if (turn !== t) return;
    t.saved = new Map(forecasts.map((f) => [f.question, f]));
    t.sheet.setSession(session, forecasts);
    chip.setCount(count());
  }

  /** After a Lock, look for the next Turn's packet now and every few minutes, while the page is open. */
  function watchForNextTurn() {
    if (recheck) return;
    const look = async () => {
      recheck = 0;
      try {
        const current = await data.current();
        if (current && current.open !== turn?.model.turn) {
          await start(current.open);
          return;
        }
      } catch (err) {
        console.warn("predict: could not look for the next Turn", err);
      }
      recheck = setTimeout(look, RECHECK_MS);
    };
    recheck = setTimeout(look, 0);
  }

  app.hash.register("turn", {
    get: () => (turn?.sheet.isOpen ? screenToHash(turn.sheet.screen) : null),
    set(value) {
      if (!turn) want = value;
      else applyHash(value);
    },
  });

  // A click on one of the Turn's places jumps the sheet to its Question. This handler runs before the City view's,
  // and a click on the place already shown falls through to open its panel.
  app.on("mapclick", (ev) => {
    if (!turn?.sheet.isOpen || app.mode) return false;
    const x = turn.place.questionAt(ev);
    const shown = turn.sheet.screen;
    if (!x || (shown.kind === "q" && shown.i === x.index)) return false;
    turn.sheet.showQuestion(x);
    return true;
  });
  app.on("mode", () => turn?.sheet.lostDock());

  data.current().then(
    (current) => {
      if (!current) return;
      button = app.ui.addTopButton({
        id: "pr-chip",
        icon: "🎯",
        label: "Turn",
        title: "Open this week's Turn",
        onClick: () => {
          if (!turn) return;
          if (turn.sheet.isOpen) turn.sheet.close();
          else turn.sheet.open(undefined, { focus: true });
        },
      });
      button?.setAttribute("aria-pressed", "false");
      return start(current.open);
    },
    (err) => console.warn("predict: could not read current.json", err),
  ).catch((err) => console.warn("predict: the Turn did not load", err));
}
