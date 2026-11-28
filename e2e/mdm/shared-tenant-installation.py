"""Run the Web shared-tenant journey against an ordinary, fixed MDM installation."""
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import socket
import ssl
import subprocess
import sys
import tempfile
import traceback
import uuid
from urllib.parse import urlsplit

WEB = Path(sys.argv[1]).resolve()
BACKEND = Path.cwd()
sys.dont_write_bytecode = True
sys.path.insert(0, str(BACKEND / 'hack'))
from build_run import LEASE_ENV
from candidate_installation import tls
from candidate_installation_driver import Browser, Installation, until
from candidate_runtime import image_identity, verify_candidate
from dev_environment import private
from gateway_fixture import Gateway
from ingress_network import Ingress

RECOVERY = BACKEND / 'artifacts/dev-environment' / (
    'web-shared-' + hashlib.sha256(str(WEB).encode()).hexdigest()[:16]
)
MARKER = RECOVERY / 'owner.json'
BROWSER_OWNER_ENV = 'RSS_WEB_MDM_BROWSER_OWNER'
CHROMIUM_GROUP = 'chromium.group'


def publish_private(path, value):
    staged = path.with_suffix(path.suffix + '.pending')
    try:
        private(staged, value)
        staged.replace(path)
    finally:
        staged.unlink(missing_ok=True)


def open_installation(root, project):
    compose = root / 'production.compose.yaml'
    # The fixture owns Compose interpolation. Preserve the Docker client's connection environment.
    variables = re.findall(r'\$\{(MDM_[A-Z0-9_]+)', compose.read_text())
    for key in {*variables, 'COMPOSE_PROFILES', 'COMPOSE_ENV_FILES', 'COMPOSE_DISABLE_ENV_FILE'}:
        os.environ.pop(key, None)
    owner = Installation(root, compose, project)
    idp = root / 'keycloak.compose.json'
    if idp.exists():
        owner.prefix.extend(['-f', str(idp)])
    return owner


def report_readiness(owner, browser):
    for service in ('server', 'gateway', 'maintenance'):
        try:
            capture = subprocess.run(
                [*owner.prefix, '-f', str(owner.ports_file), 'logs', '--no-color', '--tail', '16', service],
                check=True, capture_output=True, text=True, timeout=15,
            )
            categories = re.findall(r'\|\s+([a-z_]+(?:[.][a-z_]+)+: [a-z_ ]+)\s*$', capture.stdout, re.MULTILINE)
            print(json.dumps(dict(phase='readiness-diagnostic', service=service, categories=categories)), flush=True)
        except (OSError, subprocess.SubprocessError, UnicodeError) as error:
            print(json.dumps(dict(phase='readiness-diagnostic', service=service,
                classification=type(error).__name__)), flush=True)
    try:
        status, reply = browser.call('GET', '/readyz')
        print(json.dumps(dict(phase='readiness-response', status=status,
            observed=isinstance(reply, dict) and 'observation' in reply)), flush=True)
    except Exception as error:
        print(json.dumps(dict(phase='readiness-response', classification=type(error).__name__)), flush=True)


def initialize(owner):
    result = subprocess.run(
        [*owner.prefix, 'run', '--rm', '-T', 'init'], capture_output=True, text=True, timeout=600,
    )
    if result.returncode:
        output = re.sub(r'\x1b\[[0-9;]*[A-Za-z]', '', result.stdout + '\n' + result.stderr)
        categories = re.findall(
            r'^(?:installation: [a-z_]+|[a-z_]+(?:\.[a-z_]+)+: [a-z_ ]+|[A-Za-z]+Error: [A-Za-z_ ]+)',
            output, re.MULTILINE | re.IGNORECASE,
        )
        docker_failure = next((message for message in (
            'dependency failed to start', 'address already in use', 'Error response from daemon',
            'permission denied', 'container is unhealthy', 'cannot assign requested address',
        ) if message in output), None)
        print(json.dumps(dict(phase='candidate-init', categories=categories, dockerFailure=docker_failure,
                              exitCode=result.returncode)), flush=True)
        raise RuntimeError('candidate initialization failed')


def cleanup():
    if not MARKER.exists():
        return
    value = json.loads(MARKER.read_text())
    root, project = Path(value['root']), value['project']
    if (value['web'] != str(WEB)
            or not re.fullmatch(r'mdm-web-shared-[0-9a-f]{12}', project)
            or root != Path(tempfile.gettempdir()) / ('rss-web-shared-' + project[-12:])):
        raise RuntimeError('foreign Compose owner')
    if value['boot'] == boot_identity():
        stop_browser(project, root / CHROMIUM_GROUP)
    if (root / '.env').exists():
        owner = open_installation(root, project)
        ports = root / 'gateway-ports.compose.yaml'
        if ports.exists():
            owner.ports_file = ports
        owner.cleanup()
    network = Ingress(root, project, project)
    network.release()
    for command in (['ps', '-aq'], ['volume', 'ls', '-q'], ['network', 'ls', '-q']):
        result = subprocess.check_output(
            ['docker', *command, '--filter', 'label=com.docker.compose.project=' + project],
            text=True, timeout=30,
        )
        if result.strip():
            raise RuntimeError('Compose cleanup unconfirmed')
    if root.exists():
        shutil.rmtree(root)
    MARKER.unlink()


def boot_identity():
    if sys.platform == 'darwin':
        value = subprocess.check_output(['sysctl', '-n', 'kern.boottime'], text=True, timeout=10)
        return value.partition('}')[0]
    return Path('/proc/sys/kernel/random/boot_id').read_text().strip()


def browser_groups(project, record):
    env = {**os.environ, 'LC_ALL': 'C', 'TZ': 'UTC'}
    # Both BSD and procps ps append the process environment to command with BSD e.
    commands = subprocess.check_output(
        ['ps', 'eww', '-U', str(os.getuid()), '-o', 'pgid=', '-o', 'state=', '-o', 'command='],
        env=env, text=True, errors='replace', timeout=10,
    )
    owner = re.compile(r'(?<!\S)' + re.escape(f'{BROWSER_OWNER_ENV}={project}') + r'(?!\S)')
    live, owned = set(), set()
    for line in commands.splitlines():
        fields = line.split(maxsplit=2)
        if len(fields) != 3 or not fields[0].isdecimal() or fields[1].startswith('Z'):
            continue
        group = int(fields[0])
        if group <= 1:
            continue
        live.add(group)
        if owner.search(fields[2]):
            owned.add(group)
    if record.exists():
        group_text, started = record.read_text().splitlines()
        group = int(group_text)
        if group in live:
            leader = subprocess.run(['ps', '-p', group_text, '-o', 'lstart='],
                                    env=env, capture_output=True, text=True, timeout=10)
            if leader.returncode not in (0, 1) or leader.stderr:
                raise RuntimeError('Chromium session identity unavailable')
            # The kernel retains the session ID while orphaned members still hold it.
            if leader.returncode == 1 or leader.stdout.strip() == started:
                owned.add(group)
    return live, owned


def stop_browser(project, record):
    # Verify all live group members, including Chromium helpers with a stripped environment.
    groups = set()

    def stopped():
        live, owned = browser_groups(project, record)
        groups.intersection_update(live)
        groups.update(owned)
        if os.getpgrp() in groups:
            raise ValueError('browser shares the cleanup process group')
        return not groups

    for item in (signal.SIGTERM, signal.SIGKILL):
        if stopped():
            return
        for group in groups:
            try:
                os.killpg(group, item)
            except ProcessLookupError:
                continue
        try:
            until(stopped, seconds=5)
            return
        except RuntimeError:
            continue
    raise RuntimeError('Chromium cleanup unconfirmed')


def configure_oidc(owner, origin, tenant, issuer, address):
    root = '/var/lib/rss-mdm'
    runtime = json.loads(owner.read(root + '/runtime/primary/server/runtime.json'))
    request = dict(
        installation=json.loads(owner.read(root + '/installation-input.json')),
        operation_id=str(uuid.uuid4()), tenant=tenant,
        expected_revision=runtime['runtime_binding']['revision'],
        change=dict(kind='oidc', settings=dict(
            group_facts_max_age_seconds=300, return_targets={'resume': origin + '/auth/resume'},
            assurance_profiles=[], private_providers=[
                dict(tenant_id=tenant, issuer=issuer, client_id='identity-test', cidrs=[address + '/32']),
            ],
        )),
    )
    path = root + '/web-oidc-request.json'
    owner.script(
        'import os; from pathlib import Path; os.umask(0o077);'
        'Path(' + repr(path) + ').write_text(' + repr(json.dumps(request)) + ')'
    )
    receipt = json.loads(owner.product('configure-host', path))
    if receipt['requestedRevision'] != request['expected_revision'] + 1:
        raise RuntimeError('OIDC configuration was not prepared')
    owner.compose('restart', 'server', 'gateway')


def start_keycloak(owner, origin, image):
    directory = owner.root / 'keycloak'
    directory.mkdir(mode=0o700)
    hostname = 'idp.localhost'
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    idp_origin = f'https://{hostname}:{port}'
    issuer = idp_origin + '/realms/mdm'
    client_secret, password = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    publish_private(directory / 'realm.json', dict(
        realm='mdm', enabled=True, sslRequired='all',
        clients=[dict(clientId='identity-test', secret=client_secret, publicClient=False,
                      standardFlowEnabled=True, redirectUris=[origin + '/api/v1/identity/oidc/callback'],
                      attributes={'pkce.code.challenge.method': 'S256'})],
        users=[dict(username='alice', enabled=True, firstName='Alice', lastName='Fixture',
                    email='alice@example.test', emailVerified=True,
                    credentials=[dict(type='password', value=password, temporary=False)])],
    ))
    subprocess.run([
        'openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
        '-subj', f'/CN={hostname}', '-addext', f'subjectAltName=DNS:{hostname}',
        '-addext', 'basicConstraints=critical,CA:FALSE',
        '-keyout', 'tls.key', '-out', 'tls.crt',
    ], cwd=directory, check=True, capture_output=True, timeout=30)
    # Keycloak runs as its image user. The host parent of these bind sources is private.
    for name in ('realm.json', 'tls.crt', 'tls.key'):
        (directory / name).chmod(0o644)
    cert = '/opt/keycloak/data/import/tls.crt'
    overlay = owner.root / 'keycloak.compose.json'
    publish_private(overlay, dict(services=dict(idp=dict(
        image=image, command=[
            'start-dev', '--import-realm', '--http-enabled=false', f'--hostname={idp_origin}',
            f'--https-port={port}', f'--https-certificate-file={cert}',
            '--https-certificate-key-file=/opt/keycloak/data/import/tls.key',
        ],
        volumes=[f'{directory / name}:/opt/keycloak/data/import/{name}:ro'
                 for name in ('realm.json', 'tls.crt', 'tls.key')],
        networks={'default': {'aliases': [hostname]}},
        ports=[f'127.0.0.1:{port}:{port}'],
    ))))
    owner.prefix.extend(['-f', str(overlay)])
    owner.compose('up', '-d', 'idp')
    container_id = owner.compose('ps', '--quiet', 'idp')
    address = subprocess.check_output([
        'docker', 'inspect', '--format', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
        container_id,
    ], text=True, timeout=30).strip()

    def provider_ready():
        context = ssl.create_default_context(cafile=directory / 'tls.crt')
        connection = http.client.HTTPSConnection(hostname, port, context=context, timeout=3)
        try:
            connection.sock = context.wrap_socket(
                socket.create_connection(('127.0.0.1', port), timeout=3), server_hostname=hostname,
            )
            connection.request('GET', '/realms/mdm/.well-known/openid-configuration')
            with connection.getresponse() as response:
                return response.status == 200 and json.load(response)['issuer'] == issuer
        finally:
            connection.close()

    until(provider_ready, seconds=120)
    return address, dict(
        issuer=issuer, caFile=str(directory / 'tls.crt'), clientSecret=client_secret,
        idpPassword=password,
    )


def run_browser(owner, origin, inputs, first, host, keycloak):
    address, idp = start_keycloak(owner, origin, keycloak)
    configure_oidc(owner, origin, first['tenantId'], idp['issuer'], address)
    browser = Browser(origin, inputs / 'gateway-ca.crt', urlsplit(origin).port)
    until(browser.ready)
    status, public = browser.call('GET', '/api/v1/identity-host/config.json')
    if status != 200 or public.get('oidcEnabled') is not True:
        raise RuntimeError('OIDC host configuration did not reach the gateway')
    fixture = private(owner.root / 'browser.json', dict(
        origin=origin, tenant=first['tenantId'], login='administrator',
        passwordFile=str(inputs / 'administrator-password'),
        managementTenant=host['managementTenant'], platformPasswordFile=str(inputs / 'platform-password'),
        **idp,
    ))
    before = sorted(owner.compose('ps', '--status', 'running', '--quiet').splitlines())
    record = owner.root / CHROMIUM_GROUP
    env = {**os.environ, 'MDM_SHARED_BROWSER_FIXTURE': str(fixture), BROWSER_OWNER_ENV: owner.project,
           'RSS_WEB_MDM_CHROMIUM_GROUP': str(record)}
    # A detached browser must not hold the backend lease needed by independent cleanup.
    env.pop(LEASE_ENV, None)
    process = subprocess.Popen(
        ['node', str(WEB / 'e2e/mdm/react-shared-tenant-browser.mjs')],
        cwd=WEB, env=env, start_new_session=True,
    )
    try:
        if process.wait(timeout=800):
            raise RuntimeError('MDM browser journey failed')
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                stop_browser(owner.project, record)
                process.wait(timeout=5)
    after = sorted(owner.compose('ps', '--status', 'running', '--quiet').splitlines())
    if before != after:
        raise RuntimeError('Compose services changed during the browser journey')


def install():
    candidate = Path(os.environ['MDM_REACT_ADMIN_CANDIDATE']).resolve()
    pin = json.loads((WEB / 'contracts/mdm/source.json').read_text())
    manifest = verify_candidate(candidate)
    if manifest['deployment']['http-contract.json'] != pin['sha256']:
        raise RuntimeError('MDM candidate contract differs from Web pin')
    ui = image_identity(os.environ['MDM_REACT_ADMIN_WEB_IMAGE'])
    if f"{ui['os']}/{ui['architecture']}" != manifest['platform']:
        raise RuntimeError('Web image platform differs from fixed MDM candidate')
    identifier = uuid.uuid4().hex[:12]
    project = 'mdm-web-shared-' + identifier
    root = Path(tempfile.gettempdir()) / ('rss-web-shared-' + identifier)
    if root.exists():
        raise RuntimeError('temporary installation directory already exists')
    RECOVERY.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        root.mkdir(mode=0o700)
        publish_private(MARKER, dict(web=str(WEB), root=str(root), project=project, boot=boot_identity()))
    finally:
        if not MARKER.exists() and root.exists():
            root.rmdir()
    inputs = root / 'inputs'
    inputs.mkdir(mode=0o700)
    tls(inputs)
    # The browser helper uses localhost. Issue a leaf for that exact origin.
    (inputs / 'localhost.ext').write_text(
        'subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n'
        'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\n'
        'extendedKeyUsage=serverAuth\nsubjectAltName=DNS:localhost\n'
    )
    for args in (
        ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost',
         '-keyout', 'gateway.key', '-out', 'gateway.csr'],
        ['x509', '-req', '-in', 'gateway.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key',
         '-CAcreateserial', '-days', '2', '-extfile', 'localhost.ext', '-out', 'gateway.crt'],
    ):
        subprocess.run(['openssl', *args], cwd=inputs, check=True, capture_output=True, timeout=30)
    (inputs / 'gateway.key').chmod(0o600)
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        port = listener.getsockname()[1]
    origin = f'https://localhost:{port}'
    network = Ingress(root, project, project)
    for name in ('production.compose.yaml', 'render_gateway.py'):
        shutil.copy(candidate / 'deployment' / name, root / name)
    values = dict(
        MDM_POSTGRES_IMAGE=manifest['providers']['postgres'],
        MDM_GATEWAY_IMAGE=manifest['providers']['nginx'],
        MDM_SERVER_IMAGE=image_identity(manifest['image'])['id'],
        MDM_INSTALLER_IMAGE=image_identity(manifest['installer']['image'])['id'],
        MDM_WEB_IMAGE=ui['id'], MDM_INPUT_DIRECTORY=str(inputs),
        MDM_PRODUCT_ORIGIN=origin,
        MDM_GATEWAY_BIND_IP='127.0.0.1', **network.allocate(),
    )
    publish_private(root / '.env', ''.join(f'{key}={value}\n' for key, value in values.items()))
    owner = open_installation(root, project)
    services = json.loads(owner.compose('config', '--format', 'json'))['services']
    for service, key in (
        ('postgres', 'POSTGRES'), ('init', 'INSTALLER'), ('maintenance', 'INSTALLER'),
        ('server', 'SERVER'), ('gateway', 'GATEWAY'), ('web', 'WEB'),
    ):
        if services[service]['image'] != values[f'MDM_{key}_IMAGE']:
            raise RuntimeError('Compose image differs from fixed input: ' + service)
    owner.compose('up', '-d', 'postgres')
    initialize(owner)
    exported = owner.read('/var/lib/rss-mdm/runtime/gateway/gateway-ports.compose.yaml')
    owner.ports_file = root / 'gateway-ports.compose.yaml'
    publish_private(owner.ports_file, exported)
    model = json.loads(owner.compose('config', '--format', 'json'))
    spec = importlib.util.spec_from_file_location('shared_gateway', root / 'render_gateway.py')
    renderer = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(renderer)
    Gateway('', model['services']['gateway']['ports'], renderer).publish(
        owner.ports_file, isolated=True, published={port: port},
    )
    owner.compose('up', '-d')
    first = json.loads(owner.read('/var/lib/rss-mdm/installation/installation.json'))['receipt']
    browser = Browser(origin, inputs / 'gateway-ca.crt', port)
    try:
        until(browser.ready)
    except RuntimeError:
        report_readiness(owner, browser)
        raise
    status, host = browser.call('GET', '/api/v1/mdm-host/config.json')
    if status != 200:
        raise RuntimeError('public host unavailable')
    status, public = browser.call('GET', '/api/v1/identity-host/config.json')
    if status != 200 or public.get('oidcEnabled') is not False:
        raise RuntimeError('expected the ordinary OIDC-disabled installation')
    if browser.call('GET', '/api/v1/identity/oidc/callback')[0] != 404:
        raise RuntimeError('OIDC callback mounted on the disabled host')
    run_browser(owner, origin, inputs, first, host, manifest['providers']['keycloak'])
    print(json.dumps(dict(
        phase='shared-installation', result='passed',
        candidate=manifest['archive']['manifest_digest'], webImage=ui['id'],
        contract=pin['sha256'],
    )), flush=True)


def interrupt(*_args):
    raise KeyboardInterrupt()


for item in (signal.SIGINT, signal.SIGTERM):
    signal.signal(item, interrupt)
try:
    if '--cleanup' in sys.argv[2:]:
        cleanup()
    else:
        if MARKER.exists():
            raise RuntimeError('run independent cleanup first')
        install()
except BaseException as error:
    failure = traceback.extract_tb(error.__traceback__)
    print(json.dumps(dict(
        phase='shared-installation', result='failed',
        classification=type(error).__name__, recoveryDirectory=str(RECOVERY),
        frames=[f'{Path(frame.filename).name}:{frame.lineno}' for frame in failure[-5:]],
    )), flush=True)
    sys.exit(1)
