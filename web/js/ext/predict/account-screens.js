// The screens of the account: the name form of a first sign-in, My Agents and Delete account. They survive the Lock,
// because they are about the visitor and not about the Turn's Questions. `signupName` is the GitHub profile name the
// sign-in brought, for the form.
import { renderAgents, renderDelete, renderSignup } from "./account.js";
import { NO_SESSION } from "./account-line.js";

const ACCOUNT_SCREENS = new Set(["agents", "delete"]);

export function createAccountScreens(env, { signupName }) {
  const { api, model, visitor } = env;
  let name = signupName;
  let from = null;

  const enter = (prev) => {
    if (!ACCOUNT_SCREENS.has(prev.kind)) from = prev;
  };
  const leave = () => env.go(from ?? { kind: "q", i: 0 }, { focus: true });

  /** A new Player: their session replaces the signed-in-only one, and the visitor lands on Review to save. */
  async function finishSignup(session) {
    const read = session.hasSavedForecast ? await api.forecasts(model.turn) : { ok: true, forecasts: [] };
    if (read.ok) env.setSession(session, read.forecasts);
    else env.setSessionError(read.error);
    if (env.isOpen()) env.go({ kind: "review" }, { focus: true });
  }

  /** The Worker deleted the account: the session is gone, and the screen keeps its goodbye until the visitor leaves. */
  function afterDelete() {
    visitor.session = NO_SESSION;
    visitor.saved = new Map();
    env.changed();
    env.refresh();
  }

  return {
    signup: {
      survivesLock: true,
      mount(body) {
        renderSignup(body, {
          api, name, onRegistered: finishSignup,
          onRules(typed) {
            name = typed;
            env.go({ kind: "rules" }, { focus: true });
          },
        });
      },
    },
    agents: {
      survivesLock: true,
      mount(body, s, prev) {
        enter(prev);
        renderAgents(body, { api, model, onBack: leave });
      },
    },
    delete: {
      survivesLock: true,
      mount(body, s, prev) {
        enter(prev);
        renderDelete(body, { api, onDeleted: afterDelete, onBack: leave });
      },
    },
  };
}
