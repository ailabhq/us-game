# Drive the running site

A live lane boots the site from a checkout of the PR head and drives it with Playwright. This file lists the commands, the ports and the page handles a lane uses. A PR that adds something a lane must boot, such as the Worker or the `game` pipeline, adds its section here.

## Ports

| Port | Server |
|---|---|
| 8765 | The site from `web/`, run by `python3 -m pipeline serve`. |
| 8799 | Pristine usaciv `web/`, the baseline for regression and perf lanes. |

## Boot the site

The site has no build step, because `web/data/` ships prebuilt. On the operator's machine `python3` is `/opt/miniconda3/bin/python3`. The pipeline uses only the standard library, so any Python 3.11 or later runs it.

Start tmux on a private socket with `tmux -L <lane>`, where `<lane>` is a name no other lane uses, such as `p01-w4`. A shared default tmux server can give a new session the working directory of an ovnfs checkout that was removed. The server then fails with "No module named pipeline" or Errno 70.

1. From the checkout root, start the server in tmux:

	```sh
	tmux -L <lane> new-session -d -s site -c "$PWD" 'python3 -m pipeline serve --port 8765'
	```

2. Wait until the server answers:

	```sh
	until curl -sf http://127.0.0.1:8765/ -o /dev/null; do sleep 0.5; done
	```

3. When the lane is done, stop the server with `tmux -L <lane> kill-server`.

## Serve pristine usaciv as the baseline

Run these commands to serve the unchanged upstream site on port 8799:

```sh
mkdir -p /tmp/usaciv-pristine && cd /tmp/usaciv-pristine
curl -sSfLO https://karpathy.ai/usaciv/usaciv-source.zip
echo "52b3b2c3cf189b8ceff2376c48188db7ec88634d6a0f73ae254077ed50306314  usaciv-source.zip" | shasum -a 256 -c
unzip -oq usaciv-source.zip
tmux -L <lane> new-session -d -s pristine 'python3 -m http.server 8799 --bind 127.0.0.1 --directory /tmp/usaciv-pristine/usaciv/web'
until curl -sf http://127.0.0.1:8799/ -o /dev/null; do sleep 0.5; done
```

## Drive the page with Playwright

Python Playwright is installed in `/opt/miniconda3`. Its browser must match the Playwright version, so run this once per machine. The command does nothing when the browser is already installed.

```sh
/opt/miniconda3/bin/python3 -m playwright install chromium
```

Start each script from this entry point, and run it with `/opt/miniconda3/bin/python3`:

```python
from playwright.sync_api import sync_playwright

with sync_playwright() as pw:
	browser = pw.chromium.launch()
	page = browser.new_page(viewport={"width": 1600, "height": 900})
	errors = []
	page.on("pageerror", lambda e: errors.append(str(e)))
	page.on("console", lambda m: m.type == "error" and errors.append(m.text))
	page.goto("http://127.0.0.1:8765/")
	page.wait_for_function("() => window.__app?.extensions && !document.getElementById('loading')")
	page.screenshot(path="/tmp/swarm-<pr-id>/worker-<n>/<slug>.png")
	browser.close()
```

The page is ready when `#loading` is gone and `window.__app.extensions` is set. Core sets `window.__app` before the extensions install. To act on the `extensions` event, add an init script with `page.add_init_script` that waits for `window.__app` and then calls `__app.on("extensions", fn)`.

## Page handles

| Handle | Meaning |
|---|---|
| `window.__app` | The extension API. `docs/DATA_CONTRACTS.md` documents it under "Browser extension API". |
| `#turn` | The data label, "Data 2025 · ACS 2025 1-year". CSS hides it at 1380 px wide and below. Once an extension adds a top-bar button, CSS also hides it at 1720 px and below, and the Advisors extension always adds one. To see the label, load the page at 1800 px wide, or read `textContent`. |
| `#yields button.yield` | The 7 national stats. |
| `#btn-advisors` | The Advisors button. It exists once the extensions have installed. |
| `#btn-lenses` | Opens `#lens-picker`. A lens tile is `.lp-tile[data-id="<lens id>"]`, and a group header is `.lp-group h4`. |
| `#legend .title` | The name of the active lens. |
| `__app.state.lens?.id` | The id of the active lens, or `undefined` for terrain. |
| `l` key | Cycles through terrain and every lens, registered lenses included. Shift+`l` goes back. |
| `canvas#map` | The map. |
