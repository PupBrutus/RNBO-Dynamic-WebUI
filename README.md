# RNBO-Dynamic-WebUI

## Overview
A small Flask web UI for the Cycling '74 RNBO runner (e.g. on a Raspberry Pi). The page reads the
runner's OSCQuery JSON (`http://<runner>:5678/`) in the browser and builds one card per patcher
instance, with no per-patch configuration:

- **Controls** for every parameter, message inport and data ref (buffer). Values are sent to the
  runner over OSC (UDP 1234) through the Flask app.
- **Sound files**: each buffer (data ref) gets a picker listing the files in the runner's datafile
  directory (`~/Documents/rnbo/datafiles`, where the runner panel uploads to). The Flask endpoint
  `/api/datafiles` asks the runner for the listing (JSON-RPC `file_read` with `filetype: datafile`
  sent to `/rnbo/cmd`, reply read from `/rnbo/resp`) and caches it until
  `/rnbo/info/datafile_dir_mtime` changes, so uploads appear on the next hover/touch of the picker or
  within 10 s. After you pick a file, the page reads the buffer back to confirm the runner loaded it.
- **Routing**: each card shows where its audio comes from and goes to, read from the instance's JACK
  connections (`/rnbo/inst/N/jack/connections/audio/{sinks,sources}`). `system:capture_*` is shown
  as **Mic in**, `system:playback_*` as **Output** and `rnbo-record` as **Recorder**. Click an
  instance chip to jump to its card.
- **Live sync**: the page opens a WebSocket to the runner's OSCQuery server (same port, 5678) and
  sends `LISTEN` for every param and buffer it shows. Any change, whether it comes from this page,
  another browser, the runner's own panel or the patch itself (e.g. one param switching another
  off), updates the control immediately. When instances or ports are added or removed
  (`PATH_ADDED` / `PATH_REMOVED`), the page re-renders. The header shows **Live** while connected
  and reconnects automatically. Inports have no stored value, so they can't be synced.
- **Runner Panel tab**: the header switches between these controls and the runner's own web panel,
  shown in a frame so both are reachable from one page, including the phone's captive-portal sheet
  on the hotspot. An **Open in new tab** link opens the panel itself (`http://<runner>:3000/`).
  The panel sends `X-Frame-Options: SAMEORIGIN`, so the frame loads it through an nginx proxy on
  port 3001 that drops that header and allows framing only by pages on port 8080:
  ```nginx
  server {
      listen 3001;
      client_max_body_size 0;       # panel uploads audio files and patchers
      proxy_request_buffering off;
      location / {
          proxy_pass http://127.0.0.1:3000;
          proxy_set_header Host $http_host;
          proxy_hide_header X-Frame-Options;
          add_header Content-Security-Policy "frame-ancestors 'self' http://*:8080" always;
      }
  }
  ```
  Without the proxy the tab stays blank; the link still works.
- **Responsive layout**: a multi-column grid on wide screens, a single column with larger touch
  targets on phones (< 600 px).

## Control metadata (`@meta`)
RNBO's `[param]` and `[inport]` objects (and buffers/data refs) take a `@meta` attribute. The runner
exposes it at `.../params/<name>/meta` and `.../messages/in/<name>/meta`, and the web UI reads it as
JSON to decide how each control looks. Comments in the patch are not exported, so `@meta` is the way
to give controls a label and type.

In Max, set it on the object, e.g. in the inspector or in the box:

```
[inport in1 @meta {"label":"Play","ui":"button"}]
[inport in2 @meta {"label":"Stop","ui":"button"}]
[inport in3 @meta {"label":"Loop","ui":"toggle"}]
[param playrate @min -4 @max 4 @meta {"label":"Speed","order":1}]
```

Then re-export to the runner. To check what arrived, open
`http://<runner>:5678/rnbo/inst/<N>/messages/in/<name>/meta` (or `.../params/<name>/meta`): the
`VALUE` must be valid JSON with double-quoted keys. If Max has stripped the quotes when typed into
the object box, set the attribute in the inspector instead.

| Key     | Applies to            | Meaning |
|---------|-----------------------|---------|
| `label` | all                   | Text shown on the control. Default: the param's display name, else its name. |
| `ui`    | all                   | `button`, `toggle`, `slider`, `text`, `menu` (enum params) or `hidden`. |
| `value` | button, toggle, text  | Value a button sends / a toggle sends when on / text box default. Default `1` (params: the max). |
| `min`, `max`, `step` | slider | Slider range. Params default to their RNBO range; inports default to 0–1. |
| `order` | all                   | Number; lower comes first in its list (the ungrouped controls, or its section). Controls without it follow, params before inports before buffers. |
| `description` | all             | Plain-language explanation of the control. Shown as a tooltip on hover and in a panel when the (i) next to the label is clicked or tapped. Buttons get it as a tooltip only. |
| `unit` | slider, text            | Unit text shown next to the value, overriding the param's `@unit` (e.g. `"Hz"`, `"semitones"`). |
| `labels` | menu                 | Object mapping enum values to the text shown, e.g. `{"single":"Single File"}`. Values not listed show as-is. |
| `section` | all                 | Groups the control under a heading with this name. Controls without a section come first. |
| `priority` | all                | Number; orders sections. Sections with a priority come first (lowest first), then the rest alphabetically. A section takes the lowest priority any of its controls gives. |

Control types:

- **button**: momentary; sends `value` once per press. Consecutive buttons share a row (e.g. Play | Stop).
- **toggle**: sends `value` (default 1) when switched on and `0` when off. Inports have no readable
  state in the runner, so an inport toggle remembers its last position in the browser (localStorage).
- **slider**: continuous value.
- **text**: on a param, a text box showing the current value that sends when you press Enter or
  leave the field (Escape cancels). Float params open a numeric keypad on phones, and values outside
  the param's range are clamped; anything that isn't a number is discarded. On an inport, a text box
  and a Send button (sends whatever you type, again on each press).
- **hidden**: not shown.

Example: a play-mode menu and a group of timer settings shown together under "Intermittent":

```
[param playmode @enum single loop intermittent @meta {"label":"Play Mode","labels":{"single":"Single File","loop":"Loop","intermittent":"Intermittent"}}]
[param time @min 0 @max 600 @value 5 @meta {"label":"Interval","ui":"text","section":"Intermittent","order":1}]
[param variance @min 0 @max 600 @meta {"label":"Variance (±)","ui":"text","section":"Intermittent","order":2}]
[param time_scale @enum seconds minutes hours @meta {"label":"Time Scale","section":"Intermittent","order":3}]
```

Defaults when `@meta` is empty or not valid JSON:

- Float params → slider. Enum params with values `0`/`1` → toggle. Other enum params → menu.
- Inports are guessed from their name: words `play`, `start`, `stop`, `trigger`, `trig`, `bang`,
  `reset` → button; `loop`, `mute`, `on`, `enable` → toggle; anything else (e.g. `in1`) → text box + Send.

The `meta` value is also writable on the runner at runtime (via OSC/OSCQuery), but that is not saved
with the patch; setting `@meta` in Max is the durable way.

## Installation
1. Clone the repository:
    ```sh
    git clone https://github.com/PupBrutus/RNBO-Dynamic-WebUI.git
    ```
2. Navigate to the project directory:
    ```sh
    cd RNBO-Dynamic-WebUI
    ```
3. Install the required dependencies:
    ```sh
    pip install -r requirements.txt
    ```

## Usage
On the machine running the RNBO runner:
```sh
python app.py
```
Then open `http://<host>:8080/`. The app listens on all interfaces, and the page connects to the
runner at the same address you opened it with (e.g. the Pi's hotspot address, its LAN address or
`sirensong.local`), so it works over ethernet or the hotspot without configuration.

To develop on another machine against a remote runner, point the app at it (and optionally change
the port):
```sh
RNBO_HOST=192.168.1.104 PORT=8091 python app.py
```
The runner's OSCQuery server allows cross-origin requests, so the browser can read it directly.

## License
This project is licensed under the Creative Commons Attribution-NonCommercial 4.0 International License. To view a copy of this license, visit [https://creativecommons.org/licenses/by-nc/4.0/](https://creativecommons.org/licenses/by-nc/4.0/).
