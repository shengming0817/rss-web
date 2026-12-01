"""Run the production Web against the enrolled device in the pinned MDM host test."""
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

WEB = Path(__file__).resolve().parents[2]
BACKEND = Path.cwd()
sys.dont_write_bytecode = True
sys.path.insert(0, str(BACKEND / 'hack'))
from gateway_fixture import render


def stop(child):
    if child.poll() is None:
        os.killpg(child.pid, signal.SIGTERM)
        try:
            child.wait(timeout=12)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=5)
            raise RuntimeError('child did not terminate gracefully')


def browser(root, coordinates):
    origin = urlsplit(coordinates['origin'])
    upstream = urlsplit(coordinates['upstream'])
    assert origin.scheme == 'https' and origin.hostname and upstream.hostname == '127.0.0.1'
    for name in ('ui.json', 'mdm.json'):
        (root / name).write_text(json.dumps(coordinates['hostConfig'][name]))
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN='+origin.hostname, '-addext', 'subjectAltName=DNS:'+origin.hostname,
                    '-keyout', str(root/'server.key'), '-out', str(root/'server.crt')],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=20)
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    config = render(BACKEND/'deployment', origin=origin.geturl(), backend=upstream.netloc,
                    certificates=str(root), web=False, bootstrap_origins=(origin.geturl(),),
                    body_limits=BACKEND/'crates/management-http/src/body_limits.json').configuration
    mime = os.environ.get('MDM_NGINX_MIME_TYPES', '/opt/homebrew/etc/nginx/mime.types' if sys.platform=='darwin' else '/etc/nginx/mime.types')
    config = config.replace('listen 443 ssl', f'listen 127.0.0.1:{port} ssl').replace('/tmp/mdm-', str(root/'mdm-')).replace('/etc/nginx/mime.types', mime)
    location = 'root "'+str(WEB/'apps/mdm/dist')+'"; try_files $uri $uri/ /index.html;'
    if os.environ.get('MDM_REACT_WEB_IMAGE'):
        from dev_environment import Environment
        environment = Environment(BACKEND, group='react-auth-browser')
        endpoint = environment.compose('-f', str(environment.root/'web.compose.json'), 'port', 'web', '8080').strip()
        location = 'proxy_pass http://'+endpoint+';'
    config = config.replace('location / { return 404; }', 'location / { '+location+' }')
    path = root/'nginx.conf'
    path.write_text(config)
    gateway = subprocess.Popen(['nginx', '-p', str(root), '-c', str(path), '-g', 'daemon off; master_process off;'], start_new_session=True)
    try:
        deadline = time.monotonic() + 10
        while True:
            if gateway.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError('paired gateway startup failed')
            try:
                with socket.create_connection(('127.0.0.1', port), timeout=1):
                    break
            except OSError:
                time.sleep(.1)
        public = {key: coordinates[key] for key in ('origin', 'tenant', 'bindingId')}
        subprocess.run(['node', str(WEB/'e2e/mdm/platform-sso-browser.mjs')], cwd=WEB,
                       input=json.dumps(dict(public, port=port)), text=True, check=True, timeout=65)
    finally:
        stop(gateway)


def interrupted(*_):
    raise InterruptedError()


def main():
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    with tempfile.TemporaryDirectory(prefix='rss-psso-', dir='/tmp') as directory, socket.socket(socket.AF_UNIX) as server:
        root = Path(directory)
        path = root/'host.sock'
        server.bind(str(path))
        server.listen(1)
        server.settimeout(1)
        host = subprocess.Popen(['make', 't2', 'MODULE=registration.device_access'], cwd=BACKEND,
                                env={**os.environ,'MDM_T2_PLATFORM_BROWSER_SOCKET':str(path)}, start_new_session=True)
        try:
            deadline = time.monotonic() + 2400
            while host.poll() is None and time.monotonic() < deadline:
                try:
                    peer, _ = server.accept()
                    break
                except socket.timeout:
                    continue
            else:
                raise RuntimeError('installed MDM fixture did not publish its browser coordinates')
            with peer:
                peer.settimeout(80)
                with peer.makefile('rb') as stream:
                    coordinates = json.load(stream)
                try:
                    browser(root, coordinates)
                except Exception:
                    peer.sendall(bytes([0]))
                    host.wait(timeout=60)
                    raise
                peer.sendall(bytes([1]))
            if host.wait(timeout=300):
                raise RuntimeError('installed MDM fixture failed after Chromium')
        finally:
            stop(host)


if __name__ == '__main__':
    main()
