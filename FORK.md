# Fork record

us-game is a fork of [usaciv](https://karpathy.ai/usaciv/) by Andrej Karpathy, under the MIT licence in `LICENSE`. The commit `chore: import usaciv source unchanged` adds the contents of `usaciv-source.zip` (sha256 `52b3b2c3cf189b8ceff2376c48188db7ec88634d6a0f73ae254077ed50306314`) with no edits. Every later change to a file from that zip is its own commit and has a row in the table below, per [Fork changes to usaciv core](https://github.com/fnefh/us-game/issues/15). Files that exist only in this fork have no row.

| Commit | Files | Why | Upstreamable |
|---|---|---|---|
| `feat(lenses): add app.registerLens for extension lenses` | `web/js/main.js`, `web/js/ui/lenses.js`, `docs/DATA_CONTRACTS.md` | An extension lens has to work like a lens from `lenses.json`, in the picker, the `l` cycle and `#lens=` links. The Game lenses, My record and Governors, need it. | Yes. The API has no game code in it. |
| `feat(topbar): label the data year "Data"` | `web/js/ui/topbar.js` | The top bar said "Turn 2025" for the data vintage. In the game a Turn is a forecast week, so the label now reads "Data 2025". The `#turn` id stays. | No. Upstream has no game Turn for the label to clash with. |
| `fix(lenses): keep a saved recent lens until it registers` | `web/js/ui/lenses.js`, `docs/DATA_CONTRACTS.md` | The quick row dropped a saved lens id on the first paint, before an extension had registered it, and wrote the shorter list back. A Game lens a visitor had used vanished from the row after one reload. The row now keeps the saved list and shows the ids that have registered. | Yes. It changes no behaviour for the stock lenses. |
| `fix(lenses): fire "lens" when registerLens replaces the active lens` | `web/js/main.js`, `docs/DATA_CONTRACTS.md` | Replacing the active lens through `registerLens` changed the lens without telling listeners, and the Advisors map picker compares lenses by identity. The `lens` event now fires on that path too. | Yes. The event already exists and now fires where it was missed. |
| `feat(ext): load the predict extension` | `web/js/ext/index.js` | The extension list names every extension that loads. The prediction game's extension goes first, so its `mapclick` handler runs before the City view's. | No. It names a game extension. |

To see a patch, run `git log -p -F --grep '<commit>'` with a commit title from the table.
