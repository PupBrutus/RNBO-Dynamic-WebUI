from flask import Flask, jsonify, render_template, request
from jinja2 import TemplateNotFound
from pythonosc.udp_client import SimpleUDPClient
import json
import os
import threading
import time
import urllib.request
import uuid

app = Flask(__name__, template_folder='templates', static_folder='static')


def detect_server():
    """Return the RNBO runner host this app talks to.

    Set the RNBO_HOST environment variable to point at a runner on another
    machine (e.g. when developing on a laptop against the Pi). Otherwise the
    runner is on this machine and listens on all interfaces, so 127.0.0.1
    reaches it whether the Pi is on ethernet, its hotspot, or neither.
    """
    return os.environ.get('RNBO_HOST') or '127.0.0.1'


def browser_server():
    """Return the runner host the browser should connect to.

    With RNBO_HOST set, that host. Otherwise the address the browser used to
    load this page (10.20.1.1 on the hotspot, the LAN address or
    sirensong.local on ethernet), since the runner is on the same machine.
    """
    override = os.environ.get('RNBO_HOST')
    if override:
        return override
    host = request.host  # e.g. "10.20.1.1:8080" or "[fe80::1]:8080"
    if host.startswith('['):
        return host[:host.index(']') + 1]
    return host.split(':')[0]


def to_osc_value(value):
    """Send numbers (including negatives) as floats, anything else as a string."""
    try:
        return float(value)
    except (TypeError, ValueError):
        return value


OSC_PORT = 1234
QUERY_PORT = 5678
PANEL_PORT = 3000  # the runner's own web panel ("Open in new tab" link)
# The panel refuses to be framed by another origin (X-Frame-Options: SAMEORIGIN),
# so the "Runner Panel" tab frames it through an nginx proxy on the Pi that
# drops that header (see README, "Runner Panel tab").
PANEL_FRAME_PORT = 3001

# Datafile listing cache, keyed on the runner's datafile_dir_mtime so uploads
# and deletions made in the runner panel show up on the next request.
_datafiles_lock = threading.Lock()
_datafiles_cache = {'mtime': None, 'files': []}


def query_value(server, path):
    """Read one OSCQuery node's VALUE from the runner."""
    with urllib.request.urlopen(f'http://{server}:{QUERY_PORT}{path}', timeout=2) as res:
        return json.load(res).get('VALUE')


def list_datafiles(server, timeout=3.0):
    """Ask the runner for the files in its datafile directory.

    The runner answers JSON-RPC commands sent to /rnbo/cmd by writing the reply
    to /rnbo/resp. `file_read` with filetype "datafile" and no filename returns
    the directory listing as a JSON array of paths in result.content.
    """
    request_id = str(uuid.uuid4())
    command = {
        'jsonrpc': '2.0',
        'id': request_id,
        'method': 'file_read',
        'params': {'filetype': 'datafile', 'size': 1048576},
    }
    SimpleUDPClient(server, OSC_PORT).send_message('/rnbo/cmd', json.dumps(command))
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        time.sleep(0.05)
        raw = query_value(server, '/rnbo/resp')
        try:
            reply = json.loads(raw) if raw else {}
        except ValueError:
            continue
        if reply.get('id') != request_id:
            continue
        if 'error' in reply:
            raise RuntimeError(reply['error'].get('message', 'runner error'))
        paths = json.loads(reply['result']['content'])
        return sorted((p.rsplit('/', 1)[-1] for p in paths), key=str.lower)
    raise TimeoutError('runner did not answer the datafile listing request')


@app.route('/api/datafiles')
def datafiles():
    server = detect_server()
    with _datafiles_lock:  # one command in flight at a time; /rnbo/resp holds only the last reply
        try:
            mtime = query_value(server, '/rnbo/info/datafile_dir_mtime')
            if mtime is None or mtime != _datafiles_cache['mtime']:
                _datafiles_cache['files'] = list_datafiles(server)
                _datafiles_cache['mtime'] = mtime
            return jsonify(files=_datafiles_cache['files'], mtime=mtime)
        except Exception as e:
            print(f"Failed to list datafiles: {e}")
            return jsonify(error=str(e), files=_datafiles_cache['files']), 502


@app.route('/', methods=['GET', 'POST'])
def index():
    server = detect_server()
    port = str(OSC_PORT)
    data_retrieve_port = str(QUERY_PORT)
    if request.method == 'POST':
        action = request.form.get('action')
        instance_param = request.form.get('instanceParam')
        if action == 'connect':
            try:
                client = SimpleUDPClient(server, int(port))
                for key, value in request.form.items():
                    if key not in ['action', 'instanceParam']:
                        client.send_message(instance_param, to_osc_value(value))
                print(f"Sent {instance_param} to {server}:{port}")
                return '', 204  # No Content response for AJAX request
            except Exception as e:
                print(f"Failed to connect to server: {e}")
                return f"Failed to connect to server: {e}", 500

    try:
        page_server = browser_server()
        print(f"Rendering template with server: {page_server}, port: {port}, data_retrieve_port: {data_retrieve_port}")
        return render_template('index.html', server=page_server, port=port, data_retrieve_port=data_retrieve_port,
                               panel_port=PANEL_PORT, panel_frame_port=PANEL_FRAME_PORT)
    except TemplateNotFound:
        print("Template not found")
        return "Template not found", 404

if __name__ == '__main__':
    app.run(debug=False, host='0.0.0.0', port=int(os.environ.get('PORT', 8080)))  # Listen on all network interfaces
