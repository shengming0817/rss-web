"""New React authentication against the real MDM/Identity HTTPS host, without device fixtures."""
import json
import os
import re
from pathlib import Path
import signal
import ssl
import subprocess
import sys
import time
import urllib.request
import urllib.error

WEB = Path(sys.argv[1]).resolve()
BACKEND = Path.cwd()
sys.dont_write_bytecode = True
sys.path.insert(0, str(BACKEND / 'hack'))
from t2_environment import Environment, private
from candidate_fixture import TENANTS
from build_run import lease_fds
from runtime_fixture import storage

environment = Environment(BACKEND, group='react-auth-browser')
children = []
result = 'failed'
phase = 'environment'

def stop(signum=None, _frame=None):
    for child in reversed(children):
        if child.poll() is None:
            child.terminate()
    if signum:
        raise InterruptedError()

for signum in (signal.SIGINT, signal.SIGTERM):
    signal.signal(signum, stop)

try:
    environment.reset()
    os.environ['MDM_WEB_ROOT'] = str(WEB / 'apps/mdm/dist')
    initialized = environment.initialize()
    if os.environ.get('MDM_REACT_WEB_IMAGE'):
        # The existing environment owns this web container and its independent reset.
        private(environment.root/'images.json', dict(MDM_WEB_IMAGE=os.environ['MDM_REACT_WEB_IMAGE']))
        overlay = private(environment.root/'web.compose.json', dict(services=dict(web=dict(ports=['127.0.0.1::8080'], networks=['default']))))
        environment.compose('-f', str(overlay), '--profile', 'product', 'up', '-d', '--no-deps', 'web')
        endpoint = environment.compose('-f', str(overlay), 'port', 'web', '8080').strip()
        gateway = Path(initialized['gateway'])
        source = 'location / { root "'+str(WEB/'apps/mdm/dist')+'"; try_files $uri $uri/ /index.html; }'
        configuration = gateway.read_text()
        if source not in configuration: raise RuntimeError('web-gateway-location')
        private(gateway, configuration.replace(source, 'location / { proxy_pass http://'+endpoint+'; }'))
    binary = Path(os.environ['CARGO_TARGET_DIR']) / 'debug/rss-mdm'
    config_path = Path(initialized['configuration'])
    config = json.loads(config_path.read_text())
    storage(environment, binary, config)
    # Configure the actual PSSO owner so this journey verifies binding denial, not an absent service.
    key = private(environment.root / 'psso-key.pem', subprocess.run(
        ['openssl', 'genpkey', '-algorithm', 'EC', '-pkeyopt', 'ec_paramgen_curve:P-256'],
        capture_output=True, check=True, timeout=15).stdout.decode())
    config['device_access']['platform_sso'] = dict(configuration=dict(
        teamId='ABCDEFGHIJ', extensionId='com.example.da.extension', applicationId='com.example.da',
        applicationVersion='1.0', clientId='22222222-2222-4222-8222-222222222222'),
        active_key='browser', signing_keys={'browser': str(key)})
    private(config_path, config)
    log_path = private(environment.root / 'product.log', '')
    phase = 'host'
    with log_path.open('w') as log:
        for args in ([str(binary), 'serve', '--config', initialized['configuration']],
                     ['nginx', '-c', initialized['gateway'], '-g', 'daemon off;']):
            children.append(subprocess.Popen(args, cwd=BACKEND, stdout=log, stderr=log, pass_fds=lease_fds()))
        deadline = time.monotonic() + 120
        context = ssl.create_default_context(cafile=str(environment.root / 'ca.crt'))
        while True:
            if any(child.poll() is not None for child in children):
                log.flush()
                for line in log_path.read_text().splitlines():
                    category = re.match(r'^([a-z_]+(?:[.][a-z_]+)+: [a-zA-Z_ =]+|configuration (?:JSON rejected at line [0-9]+, column [0-9]+|file unavailable or unsafe))', line)
                    if category:
                        print(json.dumps(dict(phase='host-diagnostic', category=category[1])), flush=True)
                print(json.dumps(dict(phase='host-exit', processes=[dict(name=Path(child.args[0]).name, exitCode=child.poll()) for child in children], nginxErrors=re.findall(r'nginx: \[emerg\] ([a-z ]+(?:"[a-z_]+")?)', log_path.read_text())[-3:])), flush=True)
                raise RuntimeError('host-exit')
            try:
                with urllib.request.urlopen(initialized['origin'] + f'/api/v1/identity/tenants/{TENANTS[0]}/session', context=context, timeout=3):
                    pass
            except urllib.error.HTTPError as error:
                if error.code == 401:
                    break
            except (OSError, ssl.SSLError):
                pass
            if time.monotonic() >= deadline:
                raise TimeoutError('host-start')
            time.sleep(.2)
        fixture = private(environment.root / 'browser.json', dict(origin=initialized['origin'], tenant=TENANTS[0], login='admin', passwordFile=str(environment.root / 'account-password')))
        phase = 'browser'
        execution = subprocess.run(['node', str(WEB / 'e2e/mdm/react-auth-browser.mjs')], cwd=WEB,
            env={**os.environ, 'MDM_REACT_BROWSER_FIXTURE': str(fixture)}, timeout=180, pass_fds=lease_fds())
        if execution.returncode:
            raise RuntimeError('browser')
        result = 'passed'
except BaseException as error:
    print(json.dumps(dict(phase=phase, result='failed', classification=type(error).__name__)), flush=True)
finally:
    stop()
    for child in reversed(children):
        try:
            child.wait(timeout=10)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait(timeout=5)
            result = 'failed'
    # A fresh leased reset in the runner owns database and port cleanup even after interruption.
    print(json.dumps(dict(phase='react-auth-fixture', result=result)), flush=True)
    if result != 'passed':
        sys.exit(1)
