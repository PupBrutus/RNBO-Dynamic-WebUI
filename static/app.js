// RNBO Control Server - builds the UI from the runner's OSCQuery JSON (port 5678).
// Everything here is driven by the live graph; see README "Control metadata (@meta)".
(function () {
    'use strict';

    const config = window.RNBO_CONFIG || {};
    const BUTTON_WORDS = ['play', 'start', 'stop', 'trigger', 'trig', 'bang', 'reset'];
    const TOGGLE_WORDS = ['loop', 'mute', 'on', 'enable', 'enabled'];

    // ---------- helpers ----------

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    function setStatus(text, isError) {
        const status = document.getElementById('status');
        status.textContent = text;
        status.classList.toggle('status-error', !!isError);
    }

    // Parse a `meta` string from the runner. Empty or invalid JSON -> {}.
    function parseMeta(raw) {
        if (!raw || typeof raw !== 'string') return {};
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch (e) {
            console.warn('Ignoring meta that is not JSON:', raw);
            return {};
        }
    }

    // "playFile" / "play_file" / "loop-on" -> ["play", "file"] etc.
    function nameWords(name) {
        return name
            .replace(/([a-z])([A-Z])/g, '$1 $2')
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter(Boolean);
    }

    // Fallback when an inport has no meta: guess the control from its name.
    function inferInportUi(name) {
        const words = nameWords(name);
        if (words.some(w => TOGGLE_WORDS.includes(w))) return 'toggle';
        if (words.some(w => BUTTON_WORDS.includes(w))) return 'button';
        return 'text';
    }

    function prettyName(name) {
        return name.charAt(0).toUpperCase() + name.slice(1);
    }

    function formatValue(value, min, max) {
        const v = Number(value);
        if (!isFinite(v)) return String(value);
        const span = Math.abs(Number(max) - Number(min));
        const decimals = span <= 2 ? 3 : span <= 20 ? 2 : 1;
        return v.toFixed(decimals);
    }

    // Plain number for a text box: drops float32 noise (4.999999523 -> 5) without fixed decimals.
    function formatNumber(value) {
        const v = Number(value);
        return isFinite(v) ? String(Number(v.toPrecision(6))) : String(value);
    }

    // POST to Flask, which forwards the value to the runner over OSC (UDP 1234).
    function send(path, value) {
        const body = new URLSearchParams({ value: String(value), instanceParam: path, action: 'connect' });
        return fetch('/', { method: 'POST', body })
            .then(res => {
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                console.log(`Sent ${path} = ${value}`);
            })
            .catch(err => {
                console.error(`Failed to send ${path}:`, err);
                setStatus(`Send failed: ${path}`, true);
            });
    }

    // Coalesce rapid slider input to at most one send per animation frame.
    function throttledSender(path) {
        let pending = null;
        let scheduled = false;
        return value => {
            pending = value;
            if (scheduled) return;
            scheduled = true;
            requestAnimationFrame(() => {
                scheduled = false;
                send(path, pending);
            });
        };
    }

    async function fetchJSON() {
        const url = `http://${config.server}:${config.queryPort}/`;
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP error! status: ${response.status}`);
        return response.json();
    }

    // ---------- controls ----------

    function controlShell(label, extraClass) {
        const row = el('div', 'control' + (extraClass ? ' ' + extraClass : ''));
        const head = el('div', 'control-head');
        head.appendChild(el('span', 'control-label', label));
        row.appendChild(head);
        return { row, head };
    }

    // Explanatory text from @meta "description". Controls with a label row get an (i) button
    // next to the label: hovering shows the text as a tooltip, clicking/tapping shows it inline
    // (tooltips don't exist on phones). Buttons without a label row get it as a tooltip only.
    let helpCount = 0;
    function attachHelp(row, text) {
        if (!row || typeof text !== 'string' || !text.trim()) return;
        const head = row.querySelector('.control-head');
        if (!head) {
            row.querySelectorAll('button').forEach(b => { b.title = text; });
            return;
        }
        const labelText = head.querySelector('.control-label')?.textContent || '';
        const help = el('p', 'control-help', text);
        help.id = `help-${++helpCount}`;
        help.hidden = true;
        const toggle = el('button', 'help-toggle', 'i');
        toggle.type = 'button';
        toggle.title = text;
        toggle.setAttribute('aria-label', `About ${labelText}`);
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-controls', help.id);
        toggle.addEventListener('click', () => {
            help.hidden = !help.hidden;
            toggle.setAttribute('aria-expanded', String(!help.hidden));
            toggle.classList.toggle('is-open', !help.hidden);
        });
        const label = head.querySelector('.control-label');
        const labelWrap = el('span', 'control-label-wrap');
        head.insertBefore(labelWrap, label);
        labelWrap.appendChild(label);
        labelWrap.appendChild(toggle);
        head.after(help);
    }

    function createSlider({ label, min, max, step, value, unit, path, onValue }) {
        const { row, head } = controlShell(label, 'control-slider');
        const readout = el('span', 'control-value', formatValue(value, min, max) + (unit ? ` ${unit}` : ''));
        head.appendChild(readout);
        const input = el('input');
        input.type = 'range';
        input.min = min;
        input.max = max;
        input.step = step || 'any';
        input.value = value;
        input.setAttribute('aria-label', label);
        const showValue = v => {
            readout.textContent = formatValue(v, min, max) + (unit ? ` ${unit}` : '');
        };
        const sendThrottled = throttledSender(path);
        input.addEventListener('input', () => {
            showValue(input.value);
            sendThrottled(input.value);
            if (onValue) onValue(input.value);
        });
        // While the user drags, ignore values coming back from the runner so the thumb doesn't jump.
        let dragging = false;
        input.addEventListener('pointerdown', () => { dragging = true; });
        ['pointerup', 'pointercancel'].forEach(type => window.addEventListener(type, () => { dragging = false; }));
        row.syncValue = v => {
            if (dragging) return;
            input.value = v;
            showValue(v);
        };
        row.appendChild(input);
        return row;
    }

    function createToggle({ label, on, path, onValue, offValue, storeKey }) {
        const { row } = controlShell(label, 'control-toggle');
        const button = el('button', 'btn btn-toggle');
        button.type = 'button';
        button.setAttribute('role', 'switch');
        const render = state => {
            button.classList.toggle('is-on', state);
            button.setAttribute('aria-checked', String(state));
            button.textContent = state ? 'On' : 'Off';
        };
        let state = !!on;
        render(state);
        button.addEventListener('click', () => {
            state = !state;
            render(state);
            if (storeKey) localStorage.setItem(storeKey, state ? '1' : '0');
            send(path, state ? onValue : offValue);
        });
        row.syncValue = v => {
            state = String(v) === String(onValue);
            render(state);
        };
        row.appendChild(button);
        return row;
    }

    function createButton({ label, path, value }) {
        const row = el('div', 'control control-button');
        const button = el('button', 'btn btn-trigger', label);
        button.type = 'button';
        button.addEventListener('click', () => {
            send(path, value);
            button.classList.add('is-flash');
            setTimeout(() => button.classList.remove('is-flash'), 150);
        });
        row.appendChild(button);
        return row;
    }

    // Inports: a text box and a Send button, since sending the same message again is meaningful.
    function createTextSend({ label, path, value }) {
        const { row } = controlShell(label, 'control-text');
        const form = el('form', 'text-send');
        const input = el('input');
        input.type = 'text';
        input.value = value;
        input.setAttribute('aria-label', label);
        const button = el('button', 'btn', 'Send');
        button.type = 'submit';
        form.addEventListener('submit', event => {
            event.preventDefault();
            send(path, input.value);
        });
        form.appendChild(input);
        form.appendChild(button);
        row.appendChild(form);
        return row;
    }

    // Params: a text box that sends when the edit is committed (Enter, or leaving the field).
    // Escape, or a non-number in a numeric param, puts the last value back. Partial input
    // ("1" on the way to "15") is never sent.
    function createTextField({ label, path, value, numeric, min, max, unit }) {
        const { row, head } = controlShell(label, 'control-text');
        if (unit) head.appendChild(el('span', 'control-value', unit));
        const input = el('input', 'text-field');
        input.type = 'text';
        if (numeric) input.inputMode = 'decimal'; // numeric keypad on phones
        input.setAttribute('aria-label', label);
        input.enterKeyHint = 'done';
        const show = v => (numeric ? formatNumber(v) : String(v));
        let committed = show(value);
        input.value = committed;

        input.addEventListener('change', () => {
            let next = input.value.trim();
            if (numeric) {
                const n = Number(next);
                if (next === '' || !isFinite(n)) {
                    input.value = committed;
                    return;
                }
                // Clamp to the param's range so the box shows what the runner will store.
                next = show(Math.min(Math.max(n, Number(min)), Number(max)));
                input.value = next;
            }
            if (next === committed) return;
            committed = next;
            send(path, next);
        });
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') {
                input.blur(); // fires `change`
            } else if (event.key === 'Escape') {
                input.value = committed;
                input.blur();
            }
        });
        // Don't overwrite what the user is typing.
        row.syncValue = v => {
            committed = show(v);
            if (document.activeElement !== input) input.value = committed;
        };
        row.appendChild(input);
        return row;
    }

    // `labels` (optional) maps an option's value to the text shown for it.
    function createSelect({ label, options, value, path, labels }) {
        const { row } = controlShell(label, 'control-select');
        const select = el('select');
        select.setAttribute('aria-label', label);
        options.forEach(optionValue => {
            const opt = el('option', null, (labels && labels[optionValue]) || optionValue);
            opt.value = optionValue;
            if (optionValue === value) opt.selected = true;
            select.appendChild(opt);
        });
        select.addEventListener('change', () => send(path, select.value));
        row.syncValue = v => { select.value = String(v); };
        row.appendChild(select);
        return row;
    }

    // ---------- params / inports / data refs ----------

    // Returns { el, order, group, sortKey } or null when hidden/unsupported.
    function buildParam(paramId, param) {
        const c = param.CONTENTS || {};
        const meta = parseMeta(c.meta?.VALUE);
        if (meta.ui === 'hidden') return null;
        const label = meta.label || c.display_name?.VALUE || paramId;
        const path = param.FULL_PATH;
        const range = (param.RANGE && param.RANGE[0]) || {};
        const vals = range.VALS;
        const isBinaryEnum = Array.isArray(vals) && vals.length === 2 && vals[0] === '0' && vals[1] === '1';
        let ui = meta.ui;
        if (!ui) {
            if (param.TYPE === 'f') ui = 'slider';
            else if (param.TYPE === 's' && isBinaryEnum) ui = 'toggle';
            else if (param.TYPE === 's' && Array.isArray(vals)) ui = 'menu';
            else return null;
        }

        let node;
        const min = meta.min ?? range.MIN ?? 0;
        const max = meta.max ?? range.MAX ?? 1;
        const labels = meta.labels && typeof meta.labels === 'object' ? meta.labels : null;
        if (ui === 'toggle') {
            const onValue = meta.value ?? (Array.isArray(vals) ? vals[vals.length - 1] : max);
            const offValue = Array.isArray(vals) ? vals[0] : min;
            node = createToggle({ label, path, on: String(param.VALUE) === String(onValue), onValue, offValue });
        } else if (ui === 'menu' && Array.isArray(vals)) {
            node = createSelect({ label, options: vals, value: param.VALUE, path, labels });
        } else if (ui === 'button') {
            node = createButton({ label, path, value: meta.value ?? max });
        } else if (ui === 'text') {
            const numeric = param.TYPE === 'f';
            const value = meta.value ?? (numeric ? formatNumber(param.VALUE) : param.VALUE);
            node = createTextField({ label, path, value, numeric, min, max, unit: meta.unit ?? c.unit?.VALUE });
        } else if (param.TYPE === 'f') {
            node = createSlider({ label, path, min, max, step: meta.step, value: param.VALUE, unit: meta.unit ?? c.unit?.VALUE });
        } else if (Array.isArray(vals)) {
            node = createSelect({ label, options: vals, value: param.VALUE, path, labels });
        } else {
            return null;
        }
        if (node.syncValue) {
            // Enum updates may arrive as an index rather than the value's name.
            const toValue = v => (typeof v === 'number' && Array.isArray(vals) && !vals.includes(String(v)) && vals[v] !== undefined ? vals[v] : v);
            bindValue(path, v => node.syncValue(toValue(v)));
        }
        attachHelp(node, meta.description);
        return { el: node, ...placement(meta), group: 0, sortKey: c.index?.VALUE ?? paramId };
    }

    function buildInport(messageId, message) {
        const meta = parseMeta(message.CONTENTS?.meta?.VALUE);
        if (meta.ui === 'hidden') return null;
        const label = meta.label || prettyName(messageId);
        const path = message.FULL_PATH;
        const ui = meta.ui || inferInportUi(messageId);
        const storeKey = `rnbo:${path}`;
        let node;
        if (ui === 'button') {
            node = createButton({ label, path, value: meta.value ?? 1 });
        } else if (ui === 'toggle') {
            // Inports have no readable state, so the last toggle position is kept in this browser.
            node = createToggle({
                label, path, storeKey,
                on: localStorage.getItem(storeKey) === '1',
                onValue: meta.value ?? 1,
                offValue: 0
            });
        } else if (ui === 'slider') {
            const min = meta.min ?? 0;
            const max = meta.max ?? 1;
            const stored = localStorage.getItem(storeKey);
            node = createSlider({
                label, path, min, max, step: meta.step,
                value: stored !== null ? stored : min,
                onValue: v => localStorage.setItem(storeKey, v)
            });
        } else {
            node = createTextSend({ label, path, value: meta.value ?? '1' });
        }
        attachHelp(node, meta.description);
        return { el: node, ...placement(meta), group: 1, sortKey: messageId };
    }

    // ---------- sound files (data refs) ----------

    // Files in the runner's datafile directory, fetched through Flask (/api/datafiles),
    // which asks the runner directly and caches on the directory's mtime.
    const datafiles = { files: [], error: null };
    const filePickers = new Set(); // refresh callbacks of the pickers currently on the page

    async function loadDatafiles() {
        try {
            const res = await fetch('/api/datafiles');
            const body = await res.json();
            datafiles.files = body.files || [];
            datafiles.error = res.ok ? null : body.error || `HTTP ${res.status}`;
        } catch (error) {
            datafiles.error = String(error);
        }
        filePickers.forEach(refresh => refresh());
    }

    async function readNodeValue(path) {
        const res = await fetch(`http://${config.server}:${config.queryPort}${path}`);
        return (await res.json()).VALUE;
    }

    function createFilePicker({ label, value, path }) {
        const { row } = controlShell(label, 'control-select control-file');
        const select = el('select');
        select.setAttribute('aria-label', label);
        const note = el('div', 'file-note');
        let current = value || '';

        function setNote(text, kind) {
            note.textContent = text;
            note.className = 'file-note' + (kind ? ` file-note-${kind}` : '');
        }

        function populate() {
            if (document.activeElement === select) return; // don't rebuild an open list
            select.replaceChildren();
            const placeholder = el('option', null, datafiles.files.length ? 'Choose a sound file…' : 'No sound files on the device');
            placeholder.value = '';
            placeholder.disabled = true;
            select.appendChild(placeholder);
            const names = datafiles.files.includes(current) || !current ? datafiles.files : [current, ...datafiles.files];
            names.forEach(name => {
                const opt = el('option', null, name);
                opt.value = name;
                select.appendChild(opt);
            });
            select.value = current;
            if (!current) placeholder.selected = true;
            if (datafiles.error) setNote(`Could not list files: ${datafiles.error}`, 'error');
            else if (current && !datafiles.files.includes(current)) setNote(`Loaded: ${current} (no longer on the device)`, 'warn');
            else if (current) setNote(`Loaded: ${current}`, 'ok');
            else setNote('No file loaded');
        }

        // Pick up newly uploaded files before the list opens (hover on desktop, touch on phones).
        select.addEventListener('pointerenter', loadDatafiles);
        select.addEventListener('touchstart', loadDatafiles, { passive: true });
        select.addEventListener('blur', populate);
        select.addEventListener('change', async () => {
            const wanted = select.value;
            setNote(`Loading ${wanted}…`);
            await send(path, wanted);
            // Confirm the runner actually loaded it by reading the data ref back.
            for (let i = 0; i < 20; i++) {
                await new Promise(r => setTimeout(r, 150));
                try {
                    if ((await readNodeValue(path)) === wanted) {
                        current = wanted;
                        setNote(`Loaded: ${wanted}`, 'ok');
                        return;
                    }
                } catch (e) { /* keep trying until the timeout */ }
            }
            setNote(`Runner did not confirm loading ${wanted}`, 'error');
        });

        row.syncValue = v => {
            current = v || '';
            populate();
        };

        populate();
        filePickers.add(populate);
        row.appendChild(select);
        row.appendChild(note);
        return row;
    }

    function buildDataRef(dataRefId, dataRef) {
        const meta = parseMeta(dataRef.CONTENTS?.meta?.VALUE);
        if (meta.ui === 'hidden') return null;
        const node = createFilePicker({
            label: meta.label || prettyName(dataRefId),
            value: dataRef.VALUE,
            path: dataRef.FULL_PATH
        });
        bindValue(dataRef.FULL_PATH, node.syncValue);
        attachHelp(node, meta.description);
        return { el: node, ...placement(meta), group: 2, sortKey: dataRefId };
    }

    // Where a control goes in its card: `order` within its list, and an optional `section`
    // (heading text) with an optional `priority` for ordering that section among the others.
    function placement(meta) {
        const section = typeof meta.section === 'string' && meta.section.trim() ? meta.section.trim() : null;
        const priority = typeof meta.priority === 'number' ? meta.priority : null;
        return { order: meta.order, section, priority };
    }

    // Ungrouped controls first, then sections that have a priority (lowest first),
    // then sections without one, alphabetically by name.
    function groupSections(items) {
        const ungrouped = [];
        const sections = new Map();
        items.forEach(item => {
            if (!item.section) return ungrouped.push(item);
            if (!sections.has(item.section)) sections.set(item.section, { name: item.section, priority: null, items: [] });
            const s = sections.get(item.section);
            s.items.push(item);
            // A section's priority is the lowest one given by any of its controls.
            if (item.priority !== null && (s.priority === null || item.priority < s.priority)) s.priority = item.priority;
        });
        const ordered = [...sections.values()].sort((a, b) => {
            if (a.priority !== null && b.priority !== null && a.priority !== b.priority) return a.priority - b.priority;
            if ((a.priority === null) !== (b.priority === null)) return a.priority === null ? 1 : -1;
            return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
        });
        ordered.forEach(s => s.items.sort(compareItems));
        return { ungrouped: ungrouped.sort(compareItems), sections: ordered };
    }

    // Consecutive buttons share a row so transport controls sit together.
    function appendControls(container, items) {
        let strip = null;
        items.forEach(item => {
            if (item.el.classList.contains('control-button')) {
                if (!strip) {
                    strip = el('div', 'button-strip');
                    container.appendChild(strip);
                }
                strip.appendChild(item.el);
            } else {
                strip = null;
                container.appendChild(item.el);
            }
        });
    }

    function compareItems(a, b) {
        const ao = typeof a.order === 'number' ? a.order : Infinity;
        const bo = typeof b.order === 'number' ? b.order : Infinity;
        if (ao !== bo) return ao - bo;
        if (a.group !== b.group) return a.group - b.group;
        if (typeof a.sortKey === 'number' && typeof b.sortKey === 'number') return a.sortKey - b.sortKey;
        return String(a.sortKey).localeCompare(String(b.sortKey), undefined, { numeric: true });
    }

    // ---------- routing ----------

    // JACK client name ("SoundFile-5") of a port ("SoundFile-5:out1").
    function portClient(port) {
        const i = port.lastIndexOf(':');
        return i === -1 ? port : port.slice(0, i);
    }

    function describeClient(port, clients) {
        const client = portClient(port);
        if (client === 'system') {
            const p = port.slice(port.lastIndexOf(':') + 1);
            if (p.startsWith('capture')) return { key: 'system:capture', text: 'Mic in', kind: 'system' };
            if (p.startsWith('playback')) return { key: 'system:playback', text: 'Output', kind: 'system' };
        }
        if (client === 'rnbo-record') return { key: client, text: 'Recorder', kind: 'system' };
        const inst = clients[client];
        if (inst) return { key: client, text: inst.label, kind: 'instance', id: inst.id };
        return { key: client, text: client, kind: 'other' };
    }

    // Unique peers of one instance in one direction.
    // Uses /rnbo/inst/N/jack/connections/audio/{sinks|sources}; falls back to /rnbo/jack/connections/audio.
    function routingPeers(instance, jackName, direction, globalAudio, clients) {
        const audio = instance.CONTENTS?.jack?.CONTENTS?.connections?.CONTENTS?.audio?.CONTENTS;
        const ports = [];
        const side = direction === 'in' ? audio?.sinks : audio?.sources;
        if (side) {
            Object.values(side.CONTENTS || {}).forEach(p => (p.VALUE || []).forEach(v => ports.push(v)));
        } else if (globalAudio) {
            Object.entries(globalAudio).forEach(([src, node]) => {
                const sinks = node.VALUE || [];
                if (direction === 'out' && portClient(src) === jackName) ports.push(...sinks);
                if (direction === 'in' && sinks.some(s => portClient(s) === jackName)) ports.push(src);
            });
        }
        const seen = new Map();
        ports.forEach(port => {
            const d = describeClient(port, clients);
            if (!seen.has(d.key)) seen.set(d.key, d);
        });
        return [...seen.values()];
    }

    function routingRow(label, peers) {
        const row = el('div', 'route-row');
        row.appendChild(el('span', 'route-label', label));
        const list = el('span', 'route-peers');
        if (peers.length === 0) {
            list.appendChild(el('span', 'chip chip-none', 'none'));
        } else {
            peers.forEach(p => {
                const chip = el(p.kind === 'instance' ? 'a' : 'span', `chip chip-${p.kind}`, p.text);
                if (p.kind === 'instance') {
                    chip.href = `#inst-${p.id}`;
                    chip.title = `Jump to instance ${p.id}`;
                }
                list.appendChild(chip);
            });
        }
        row.appendChild(list);
        return row;
    }

    // ---------- live sync (OSCQuery LISTEN over WebSocket) ----------

    // The runner's OSCQuery server takes WebSocket connections on the same port as its HTTP JSON.
    // We LISTEN to every path that has a control; the runner then pushes each value change as a
    // binary OSC message, whoever made it (this page, another browser, the runner panel, or the
    // patch itself). Text frames announce PATH_ADDED / PATH_REMOVED / PATH_RENAMED, i.e. instances
    // or ports appearing and going away, which trigger a re-render.
    const live = {
        ws: null,
        bindings: new Map(), // OSC path -> update function for the control currently on the page
        listening: new Set(), // paths this socket has sent LISTEN for
        retryMs: 1000,
        rebuildTimer: null
    };

    function setLiveStatus(state) {
        const node = document.getElementById('liveStatus');
        if (!node) return;
        node.textContent = state === 'live' ? 'Live' : state === 'connecting' ? 'Connecting…' : 'Offline';
        node.className = `live live-${state}`;
        node.title = state === 'live'
            ? 'Receiving value changes from the runner'
            : 'Not receiving value changes; values update on Refresh';
    }

    function bindValue(path, update) {
        if (path && update) live.bindings.set(path, update);
    }

    function wsCommand(command, path) {
        if (live.ws && live.ws.readyState === WebSocket.OPEN) {
            live.ws.send(JSON.stringify({ COMMAND: command, DATA: path }));
            return true;
        }
        return false;
    }

    // Make the set of LISTENed paths match the controls on the page.
    function syncListens() {
        live.listening.forEach(path => {
            if (!live.bindings.has(path) && wsCommand('IGNORE', path)) live.listening.delete(path);
        });
        live.bindings.forEach((_, path) => {
            if (!live.listening.has(path) && wsCommand('LISTEN', path)) live.listening.add(path);
        });
    }

    // Minimal OSC 1.0 decoder: messages and bundles with the common argument types.
    function decodeOsc(buffer) {
        const bytes = new Uint8Array(buffer);
        const view = new DataView(buffer);
        const decoder = new TextDecoder();
        const messages = [];

        function readString(offset) {
            let end = offset;
            while (end < bytes.length && bytes[end] !== 0) end++;
            return [decoder.decode(bytes.subarray(offset, end)), (end + 4) & ~3];
        }

        function readMessage(offset) {
            let address, tags;
            [address, offset] = readString(offset);
            if (bytes[offset] !== 0x2c) return; // no type tag string
            [tags, offset] = readString(offset);
            const args = [];
            for (const tag of tags.slice(1)) {
                switch (tag) {
                    case 'i': args.push(view.getInt32(offset)); offset += 4; break;
                    case 'f': args.push(view.getFloat32(offset)); offset += 4; break;
                    case 'd': args.push(view.getFloat64(offset)); offset += 8; break;
                    case 'h': args.push(Number(view.getBigInt64(offset))); offset += 8; break;
                    case 's':
                    case 'S': { let s; [s, offset] = readString(offset); args.push(s); break; }
                    case 'T': args.push(true); break;
                    case 'F': args.push(false); break;
                    case 'N': args.push(null); break;
                    case 'I': args.push(Infinity); break;
                    case 'b': offset += 4 + ((view.getInt32(offset) + 3) & ~3); break;
                    default: messages.push({ address, args }); return; // unknown type: keep what we have
                }
            }
            messages.push({ address, args });
        }

        function readPacket(offset, end) {
            if (decoder.decode(bytes.subarray(offset, offset + 8)) === '#bundle\0') {
                offset += 16; // "#bundle\0" + timetag
                while (offset + 4 <= end) {
                    const size = view.getInt32(offset);
                    readPacket(offset + 4, offset + 4 + size);
                    offset += 4 + size;
                }
            } else {
                readMessage(offset);
            }
        }

        try {
            readPacket(0, bytes.length);
        } catch (e) {
            console.warn('Could not decode OSC packet', e);
        }
        return messages;
    }

    // Debounced re-render when the runner's tree changes (instance loaded, port added, ...).
    // Waits while a slider is held so the control isn't replaced mid-drag.
    function scheduleRebuild() {
        clearTimeout(live.rebuildTimer);
        live.rebuildTimer = setTimeout(() => {
            if (document.querySelector('input[type="range"]:active')) scheduleRebuild();
            else generateControls();
        }, 750);
    }

    function handleTextFrame(text) {
        let msg;
        try { msg = JSON.parse(text); } catch (e) { return; }
        const path = typeof msg.DATA === 'string' ? msg.DATA : msg.DATA?.OLD || '';
        if (['PATH_ADDED', 'PATH_REMOVED', 'PATH_RENAMED'].includes(msg.COMMAND)
            && (path.startsWith('/rnbo/inst') || path.startsWith('/rnbo/jack/connections'))) {
            scheduleRebuild();
        }
    }

    function connectLive() {
        if (!('WebSocket' in window)) return setLiveStatus('offline');
        setLiveStatus('connecting');
        const ws = new WebSocket(`ws://${config.server}:${config.queryPort}`);
        ws.binaryType = 'arraybuffer';
        live.ws = ws;
        ws.addEventListener('open', () => {
            live.retryMs = 1000;
            live.listening.clear();
            syncListens();
            setLiveStatus('live');
            // Values may have changed while we were disconnected.
            if (live.hadConnection) scheduleRebuild();
            live.hadConnection = true;
        });
        ws.addEventListener('message', event => {
            if (typeof event.data === 'string') return handleTextFrame(event.data);
            decodeOsc(event.data).forEach(({ address, args }) => {
                const update = live.bindings.get(address);
                if (update && args.length) update(args.length === 1 ? args[0] : args);
            });
        });
        ws.addEventListener('close', () => {
            if (live.ws !== ws) return;
            live.ws = null;
            live.listening.clear();
            setLiveStatus('offline');
            setTimeout(connectLive, live.retryMs);
            live.retryMs = Math.min(live.retryMs * 2, 15000);
        });
        ws.addEventListener('error', () => ws.close());
    }

    // ---------- main ----------

    async function generateControls() {
        const grid = document.getElementById('parameterControls');
        setStatus('Loading…');
        let json;
        try {
            [json] = await Promise.all([fetchJSON(), loadDatafiles()]);
        } catch (error) {
            console.error('Error fetching JSON:', error);
            setStatus(`Cannot reach runner at ${config.server}:${config.queryPort}`, true);
            return;
        }

        const rnbo = json.CONTENTS?.rnbo;
        filePickers.clear(); // pickers from the previous render are about to be replaced
        live.bindings.clear(); // so are the live-sync bindings; build*() re-registers them
        const instances = Object.entries(rnbo?.CONTENTS?.inst?.CONTENTS || {})
            .filter(([id, inst]) => /^\d+$/.test(id) && inst.CONTENTS?.name?.VALUE)
            .sort((a, b) => Number(a[0]) - Number(b[0]));

        // Map JACK client names to display labels. Duplicate patcher names get the instance number.
        const nameCount = {};
        instances.forEach(([, inst]) => {
            const n = inst.CONTENTS.name.VALUE;
            nameCount[n] = (nameCount[n] || 0) + 1;
        });
        const clients = {};
        instances.forEach(([id, inst]) => {
            const c = inst.CONTENTS;
            const alias = c.config?.CONTENTS?.name_alias?.VALUE;
            const base = alias || c.name.VALUE;
            const label = nameCount[c.name.VALUE] > 1 && !alias ? `${base} ${id}` : base;
            const jackName = c.jack?.CONTENTS?.name?.VALUE || `${c.name.VALUE}-${id}`;
            clients[jackName] = { id, label, jackName };
        });
        const globalAudio = rnbo?.CONTENTS?.jack?.CONTENTS?.connections?.CONTENTS?.audio?.CONTENTS;

        const fragment = document.createDocumentFragment();
        instances.forEach(([id, instance]) => {
            const c = instance.CONTENTS;
            const jackName = c.jack?.CONTENTS?.name?.VALUE || `${c.name.VALUE}-${id}`;
            const card = el('section', 'card');
            card.id = `inst-${id}`;

            const header = el('header', 'card-header');
            header.appendChild(el('h2', 'card-title', clients[jackName].label));
            header.appendChild(el('span', 'card-badge', `#${id}`));
            card.appendChild(header);

            const routing = el('div', 'routing');
            routing.appendChild(routingRow('From', routingPeers(instance, jackName, 'in', globalAudio, clients)));
            routing.appendChild(routingRow('To', routingPeers(instance, jackName, 'out', globalAudio, clients)));
            card.appendChild(routing);

            const items = [];
            Object.entries(c.params?.CONTENTS || {}).forEach(([pid, p]) => items.push(buildParam(pid, p)));
            Object.entries(c.messages?.CONTENTS?.in?.CONTENTS || {}).forEach(([mid, m]) => items.push(buildInport(mid, m)));
            Object.entries(c.data_refs?.CONTENTS || {}).forEach(([did, d]) => items.push(buildDataRef(did, d)));

            const controls = el('div', 'card-controls');
            const visible = items.filter(Boolean);
            if (visible.length === 0) controls.appendChild(el('p', 'card-empty', 'No controls'));
            const { ungrouped, sections } = groupSections(visible);
            appendControls(controls, ungrouped);
            sections.forEach(s => {
                const section = el('section', 'control-section');
                section.appendChild(el('h3', 'control-section-title', s.name));
                const body = el('div', 'card-controls');
                appendControls(body, s.items);
                section.appendChild(body);
                controls.appendChild(section);
            });
            card.appendChild(controls);
            fragment.appendChild(card);
        });

        grid.replaceChildren(fragment);
        syncListens();
        setStatus(`${instances.length} instances · ${new Date().toLocaleTimeString()}`);
    }

    // ---------- views: these controls / the runner's own panel ----------

    function showView(name) {
        const runner = name === 'runner';
        document.getElementById('parameterControls').hidden = runner;
        document.getElementById('runnerView').hidden = !runner;
        document.body.classList.toggle('view-runner', runner);
        document.querySelectorAll('.view-tab').forEach((tab) => {
            tab.setAttribute('aria-selected', String(tab.dataset.view === name));
        });
        // Load the panel the first time it's opened and keep it loaded after that,
        // so switching back and forth doesn't reset it.
        const frame = document.getElementById('runnerFrame');
        if (runner && !frame.getAttribute('src')) frame.src = frame.dataset.src;
    }

    window.generateControls = generateControls;
    document.addEventListener('DOMContentLoaded', () => {
        document.getElementById('refreshButton').addEventListener('click', generateControls);
        document.querySelectorAll('.view-tab').forEach((tab) => {
            tab.addEventListener('click', () => showView(tab.dataset.view));
        });
        generateControls();
        connectLive();
        // Keep sound file lists current; the server only re-lists when the directory changed.
        setInterval(() => {
            if (!document.hidden && filePickers.size) loadDatafiles();
        }, 10000);
    });
})();
