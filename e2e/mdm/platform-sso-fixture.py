"""Run the production Web against the enrolled device in the pinned MDM host test."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
from urllib.parse import urlsplit

WEB = Path(__file__).resolve().parents[2]
BACKEND = Path.cwd()
sys.dont_write_bytecode = True
sys.path.insert(0, str(BACKEND / 'hack'))
from gateway_fixture import render
from build_run import lease_fds


def browser(root, coordinates, deadline):
    def remaining(cap):
        seconds = deadline - time.monotonic()
        if seconds <= 0:
            raise TimeoutError('paired browser deadline')
        return min(cap, seconds)
    origin = urlsplit(coordinates['origin'])
    upstream = urlsplit(coordinates['upstream'])
    assert origin.scheme == 'https' and origin.hostname and upstream.hostname == '127.0.0.1'
    for name in ('ui.json', 'mdm.json'):
        (root / name).write_text(json.dumps(coordinates['hostConfig'][name]))
    subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
                    '-subj', '/CN='+origin.hostname, '-addext', 'subjectAltName=DNS:'+origin.hostname,
                    '-keyout', str(root/'server.key'), '-out', str(root/'server.crt')],
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True, timeout=remaining(15))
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
        endpoint = environment.compose('-f', str(environment.root/'web.compose.json'), 'port', 'web', '8080', timeout=remaining(10)).strip()
        location = 'proxy_pass http://'+endpoint+';'
    config = config.replace('location / { return 404; }', 'location / { '+location+' }')
    path = root/'nginx.conf'
    path.write_text(config)
    gateway = subprocess.Popen(['nginx', '-p', str(root), '-c', str(path), '-g', 'daemon off; master_process off;'])
    try:
        startup = time.monotonic() + remaining(10)
        while True:
            if gateway.poll() is not None or time.monotonic() >= startup:
                raise RuntimeError('paired gateway startup failed')
            try:
                with socket.create_connection(('127.0.0.1', port), timeout=1):
                    break
            except OSError:
                time.sleep(.1)
        public = {key: coordinates[key] for key in ('origin', 'tenant', 'bindingId')}
        subprocess.run(['node', str(WEB/'e2e/mdm/platform-sso-browser.mjs')], cwd=WEB,
                       input=json.dumps(dict(public, port=port)), text=True, check=True, timeout=remaining(60))
    finally:
        gateway.terminate()
        try:
            gateway.wait(timeout=3)
        except subprocess.TimeoutExpired:
            gateway.kill()
            gateway.wait(timeout=2)
            raise RuntimeError('paired gateway required a forced shutdown')


def main(root):
    with socket.socket(socket.AF_UNIX) as server:
        path = root/'host.sock'
        server.bind(str(path))
        server.listen(1)
        server.settimeout(1)
        report = BACKEND/'artifacts/platform-browser-t2'/root.name
        print('Platform SSO T2 report: '+str(report), flush=True)
        # The outer build runner owns the process group, checkout lease and cancellation.
        with subprocess.Popen([sys.executable, 'hack/t2.py', '--module', 'registration.device_access', '--output', str(report)], cwd=BACKEND,
                              env={**os.environ, 'MDM_T2_PLATFORM_BROWSER_SOCKET': str(path)}, pass_fds=lease_fds()) as host:
            while host.poll() is None:
                try:
                    peer, _ = server.accept()
                    break
                except socket.timeout:
                    continue
            else:
                raise RuntimeError('installed MDM fixture did not publish its browser coordinates')
            with peer:
                deadline = time.monotonic() + 80
                peer.settimeout(5)
                with peer.makefile('rb') as stream:
                    coordinates = json.load(stream)
                try:
                    browser(root, coordinates, deadline)
                except Exception:
                    peer.sendall(bytes([0]))
                    raise
                peer.sendall(bytes([1]))
            if host.wait():
                raise RuntimeError('installed MDM fixture failed after Chromium')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
