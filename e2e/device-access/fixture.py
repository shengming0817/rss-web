"""Install and exercise the shipped standalone DA candidate in a disposable Docker network."""

import base64
import hashlib
import http.client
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
import time
from urllib.parse import urlsplit
from uuid import uuid4

WEB = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(WEB / 'e2e'))
from chromium_processes import BROWSER_OWNER_ENV, stop_browser

LABEL = 'rss.web.da.fixture'
RUNTIME = '/fixture/runtime'
RP_ID = 'web-acceptance'
RP_CALLBACK = 'https://app.example.test/' + 'callback' * 140


def command(*args, input=None, timeout=90, stage=None):
    label = stage or f'{Path(args[0]).name} {args[1]}'
    try:
        result = subprocess.run(args, input=input, capture_output=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f'{label} timed out') from None
    if result.returncode:
        raise RuntimeError(f'{label} failed ({result.returncode})')
    return result.stdout


def docker(*args, **options):
    return command('docker', *args, **options).decode().strip()


def write(path, value, mode=0o600):
    if isinstance(value, (dict, list)):
        value = json.dumps(value)
    path.write_bytes(value.encode() if isinstance(value, str) else value)
    path.chmod(mode)


def wait(predicate, label, seconds=75):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(.25)
    raise RuntimeError(label + ' did not become ready')


def ports():
    with socket.socket() as web, socket.socket() as idp, socket.socket() as upstream:
        for connection in (web, idp, upstream):
            connection.bind(('127.0.0.1', 0))
        return tuple(connection.getsockname()[1] for connection in (web, idp, upstream))


def ca(directory):
    # Same isolated OpenSSL authority layout as rss-mdm/hack/task_trust_materials.py.
    directory.mkdir(mode=0o700)
    write(directory / 'index', '')
    write(directory / 'crlnumber', '01\n')
    config = directory / 'ca.conf'
    write(config, f'''[issuer]
database={directory}/index
crlnumber={directory}/crlnumber
certificate={directory}/ca.crt
private_key={directory}/ca.key
default_md=sha256
default_crl_days=2
''')
    command('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
            '-subj', '/CN=DA browser fixture', '-addext', 'basicConstraints=critical,CA:TRUE',
            '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
            '-addext', 'subjectKeyIdentifier=hash', '-keyout', directory / 'ca.key',
            '-out', directory / 'ca.crt')
    command('openssl', 'ca', '-name', 'issuer', '-config', config, '-gencrl',
            '-out', directory / 'ca.crl')
    crl = command('openssl', 'crl', '-in', directory / 'ca.crl', '-outform', 'DER')
    cert = command('openssl', 'x509', '-in', directory / 'ca.crt', '-outform', 'DER')
    return cert, crl


def tls(directory, issuer, host):
    directory.mkdir(mode=0o700)
    key, cert = directory / 'tls.key', directory / 'tls.crt'
    request, extensions = issuer / 'leaf.csr', issuer / 'leaf.ext'
    write(extensions, 'subjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n'
          'basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:' + host + '\n')
    command('openssl', 'req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=' + host,
            '-keyout', key, '-out', request)
    command('openssl', 'x509', '-req', '-in', request, '-CA', issuer / 'ca.crt',
            '-CAkey', issuer / 'ca.key', '-set_serial', str(uuid4().int), '-days', '2',
            '-extfile', extensions, '-out', cert)
    key.chmod(0o600)


def probe(origin, path, authority, *, timeout=3, headers=None):
    url = urlsplit(origin)
    context = ssl.create_default_context(cafile=str(authority))
    connection = http.client.HTTPSConnection(url.hostname, url.port, context=context, timeout=timeout)
    try:
        connection.sock = context.wrap_socket(
            socket.create_connection(('127.0.0.1', url.port), timeout=timeout), server_hostname=url.hostname,
        )
        connection.request('GET', path)
        response = connection.getresponse()
        if headers is not None:
            headers.update((name, response.getheader(name)) for name in headers)
        return response.status
    except (OSError, http.client.HTTPException):
        return None
    finally:
        connection.close()


class Fixture:
    def __init__(self, directory, candidate, contract_sha256):
        self.directory = directory
        self.project = directory.name
        self.candidate = candidate
        self.manifest = json.loads((candidate / 'candidate.json').read_text())
        if self.manifest.get('product') != 'da':
            raise ValueError('a standalone DA candidate is required')
        if self.manifest.get('deployment', {}).get('http-contract.json') != contract_sha256:
            raise RuntimeError('DA candidate manifest does not bind the fixed HTTP contract')
        self.image = self.load(self.manifest)
        self.installer = self.load(self.manifest['installer'])
        self.providers = self.manifest['providers']
        self.tenant, self.management, self.instance = (str(uuid4()) for _ in range(3))
        self.account = dict(login='administrator', password=secrets.token_urlsafe(36))
        self.reader = dict(login='fixture-reader', password=secrets.token_urlsafe(36))
        self.web_port, self.idp_port, self.upstream_port = ports()
        self.origin = f'https://localhost:{self.web_port}'
        self.device_origin = 'https://da.fixture:8444'
        self.issuer = directory / 'authority'
        self.inputs = directory / 'inputs'
        self.gateway = directory / 'gateway'
        self.pg = directory / 'pg'

    def load(self, part):
        image = part['image']
        try:
            return docker('image', 'inspect', '-f', '{{.Id}}', image)
        except RuntimeError:
            docker('load', '--input', str(self.candidate / part['archive']['file']), timeout=240)
            return docker('image', 'inspect', '-f', '{{.Id}}', image)

    def container(self, name, *options, alias=None, one_shot=False, input=None, stage=None):
        lifetime = ('--rm',) if one_shot else ('-d',)
        return docker('run', *lifetime, '--label', f'{LABEL}={self.project}',
                      '--name', f'{self.project}-{name}', '--network', self.project,
                      '--network-alias', alias or name, *options, input=input,
                      stage=stage or f'DA {name} container')

    def sql(self, statement):
        return docker('exec', '-i', f'{self.project}-pg', 'psql', '-XAtq', '-v',
                      'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'da', input=statement.encode())

    def copy_inputs(self):
        self.container('copy', '--user', '0', '--mount',
                       f'type=volume,source={self.project},target=/fixture',
                       '-v', f'{self.inputs}:/incoming:ro', '--entrypoint', 'sh', self.installer,
                       '-ec', 'cp -R /incoming/. /fixture/; chown -R 10001:10001 /fixture; chmod 700 /fixture /fixture/runtime',
                       one_shot=True)

    def install(self, operation, config):
        return self.container('installer', '--mount',
                              f'type=volume,source={self.project},target=/fixture',
                              self.installer, operation, '--config', f'/fixture/{config}',
                              one_shot=True, stage=f'DA installer {operation}')

    def configure(self):
        cert, crl = ca(self.issuer)
        tls(self.gateway, self.issuer, 'localhost')
        self.gateway.chmod(0o755)  # Workers serve the public config under a private fixture parent.
        tls(self.pg, self.issuer, 'postgres')
        self.inputs.mkdir(mode=0o700)
        runtime = self.inputs / 'runtime'
        tls(runtime, self.issuer, 'da.fixture')
        crl_server = self.directory / 'crl'
        tls(crl_server, self.issuer, 'crl.fixture')
        crl_server.chmod(0o755)
        write(crl_server / 'issuer.crl', crl, 0o644)
        write(crl_server / 'nginx.conf', '''events {}
http {
  access_log off;
  server {
    listen 9443 ssl;
    ssl_certificate /run/crl/tls.crt;
    ssl_certificate_key /run/crl/tls.key;
    location = /crl { alias /run/crl/issuer.crl; default_type application/pkix-crl; }
  }
}
''', 0o644)
        for directory, name in ((self.gateway, 'upstream-ca.crt'), (runtime, 'ca.crt')):
            shutil.copyfile(self.issuer / 'ca.crt', directory / name)
        fingerprint = hashlib.sha256(cert).hexdigest()
        b64 = lambda data: base64.b64encode(data).decode()
        issuer = dict(digest=fingerprint, mode='active', certificate=b64(cert), root=b64(cert),
                      crl=b64(crl), root_crl=b64(crl), provisioner='rss-da-device', kid='fixture')
        write(runtime / 'trust.json', dict(version=1, service_id=self.instance, origin=self.device_origin,
              tenant=self.tenant, purpose='da_device', revision=1, issuers=[issuer]))
        write(runtime / 'provider.pk8', command('openssl', 'pkcs8', '-topk8', '-nocrypt',
              '-outform', 'DER', '-in', self.issuer / 'ca.key'))
        runtime_roles = ('da_access', 'da_identity_runtime', 'da_report_projection')
        roles = (*runtime_roles, 'da_owner', 'da_identity_maintenance', 'da_identity_provisioning')
        passwords = {}
        for role in roles:
            directory = runtime if role in runtime_roles else self.inputs
            write(directory / role, secrets.token_urlsafe(36))
            passwords[role] = (RUNTIME if role in runtime_roles else '/fixture') + '/' + role
        write(self.pg / 'password', secrets.token_urlsafe(36))
        shutil.copyfile(self.pg / 'password', self.inputs / 'postgres')
        (self.inputs / 'postgres').chmod(0o600)

        def database(role):
            return dict(host='postgres', port=5432, name='da', user=role,
                        password_file=passwords.get(role, '/fixture/postgres'),
                        ca_file=RUNTIME + '/ca.crt')

        for material in ('protection', 'fingerprint', 'cursor'):
            write(runtime / material, secrets.token_bytes(32))
        installation = dict(instance=self.instance, tenant=self.tenant, management_tenant=self.management,
                            target=list(uuid4().bytes), lineage=list(uuid4().bytes), epoch=1)
        config = json.loads((self.candidate / 'deployment/da-config.example.json').read_text())
        config.update(installation=installation, database=database('da_access'),
                      identity_database=database('da_identity_runtime'),
                      inventory_database=database('da_report_projection'),
                      protection=dict(active_file=RUNTIME + '/protection', historical_files=[],
                                      fingerprint_file=RUNTIME + '/fingerprint'),
                      cursor_key_file=RUNTIME + '/cursor')
        # Enable the real custody owner for the empty materials directory; no material or receipt is seeded.
        write(runtime / 'recovery.key', secrets.token_bytes(32))
        command('openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
                '-subj', '/CN=DA recovery fixture', '-keyout', runtime / 'recovery-recipient.key',
                '-out', runtime / 'recovery-recipient.crt')
        (runtime / 'recovery-recipient.key').chmod(0o600)
        config['recovery'] = dict(active_key='browser', key_files={'browser': RUNTIME + '/recovery.key'},
            recipients=[dict(certificate_file=RUNTIME + '/recovery-recipient.crt',
                             private_key_file=RUNTIME + '/recovery-recipient.key')])
        config['browser'].update(origin=self.origin, certificate_file=RUNTIME + '/tls.crt',
                                 private_key_file=RUNTIME + '/tls.key')
        config['registration']['listener'].update(origin=self.device_origin,
              certificate_file=RUNTIME + '/tls.crt', private_key_file=RUNTIME + '/tls.key')
        config['registration'].update(trust_file=RUNTIME + '/trust.json', providers=[
            dict(purpose='da_device', issuer=fingerprint, origin='https://crl.fixture:9443',
                 tls_root_file=RUNTIME + '/ca.crt', provisioner='rss-da-device', kid='fixture',
                 provisioner_key_file=RUNTIME + '/provider.pk8'),
        ])
        self.config = config
        write(runtime / 'runtime.json', config)
        write(self.inputs / 'database.json', dict(administrator=database('postgres'),
              installation=installation, passwords=passwords))
        write(self.inputs / 'install.json', dict(database=database('da_owner'),
              installation=installation, audit=config['audit']))
        for name, tenant, login, password in (
            ('business', self.tenant, self.account['login'], self.account['password']),
            ('platform', self.management, 'platform', secrets.token_urlsafe(36)),
        ):
            write(self.inputs / (name + '-password'), password)
            write(self.inputs / (name + '.json'), dict(runtime_file=RUNTIME + '/runtime.json',
                  maintenance_database=database('da_identity_maintenance'), tenant=tenant,
                  principal=str(uuid4()), login=login, password_file=f'/fixture/{name}-password',
                  operation_id=str(uuid4())))
        return crl_server

    def publish_config(self, oidc):
        write(self.gateway / 'config.json',
              dict(canonicalOrigin=self.origin, tenant=self.tenant, oidcEnabled=oidc), 0o644)

    def start(self):
        crl_server = self.configure()
        docker('network', 'create', '--label', f'{LABEL}={self.project}', self.project)
        for volume in (self.project, self.project + '-pg'):
            docker('volume', 'create', '--label', f'{LABEL}={self.project}', volume)
        self.container('pg', '--mount', f'type=volume,source={self.project}-pg,target=/var/lib/postgresql/data',
                       '-v', f'{self.pg}:/run/fixture:ro', '-e', 'POSTGRES_DB=da',
                       '-e', 'POSTGRES_PASSWORD_FILE=/tmp/pg-tls/password', '--entrypoint', 'sh',
                       self.providers['postgres'], '-ec',
                       'set -e; install -d -o postgres -g postgres -m 700 /tmp/pg-tls; '
                       'for name in tls.key tls.crt password; do '
                       'install -o postgres -g postgres -m 600 "/run/fixture/$name" "/tmp/pg-tls/$name"; done; '
                       'exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tmp/pg-tls/tls.crt -c ssl_key_file=/tmp/pg-tls/tls.key',
                       alias='postgres')
        self.container('crl', '-v', f'{crl_server}:/run/crl:ro', self.providers['nginx'],
                       'nginx', '-c', '/run/crl/nginx.conf', '-g', 'daemon off;', alias='crl.fixture')

        def pg_ready():
            try:
                return self.sql('SELECT 1') == '1'
            except RuntimeError:
                return False

        wait(pg_ready, 'PostgreSQL')
        self.copy_inputs()
        self.install('prepare-database', 'database.json')
        self.install('install', 'install.json')
        self.install('initialize-account', 'business.json')
        self.install('initialize-account', 'platform.json')
        self.install('diagnose', 'runtime/runtime.json')
        # Only produce fixture input for the existing read-only directory journey.
        # ref: rss-mdm crates/device-access-http/tests/foundation/business.rs
        row = dict(id=RP_ID, revision=1, enabled=True, callback=RP_CALLBACK,
                   targetFingerprint='a' * 64, capabilities=['native_key'])
        self.sql(f"BEGIN; SET LOCAL rss.tenant_id='{self.tenant}'; "
                 "INSERT INTO rss_da.relying_parties(tenant_id,id,revision,document) "
                 f"VALUES('{self.tenant}','{RP_ID}',1,'{json.dumps(row)}'::jsonb); COMMIT;")
        import importlib.util
        spec=importlib.util.spec_from_file_location('da_management_fixture',Path(__file__).with_name('management-fixture.py'))
        module=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.management_case=module.seed(self)
        self.container('server', '--user', '10001:10001', '--read-only', '--cap-drop=ALL',
                       '--security-opt=no-new-privileges:true', '--mount',
                       f'type=volume,source={self.project},volume-subpath=runtime,target={RUNTIME},readonly',
                       '-p', f'127.0.0.1:{self.upstream_port}:8443',
                       self.image, 'serve', '--config', RUNTIME + '/runtime.json', alias='da.fixture')
        self.publish_config(False)
        template = (WEB / 'deploy/device-access/gateway.conf.template').read_text()
        config = template.replace('@DA_AUTHORITY@', urlsplit(self.origin).netloc)
        config = config.replace('@DA_UPSTREAM@', 'da.fixture:8443').replace('@DA_UPSTREAM_NAME@', 'da.fixture')
        write(self.gateway / 'nginx.conf', config, 0o644)
        self.container('gateway', '-p', f'127.0.0.1:{self.web_port}:8443',
                       '-v', f'{self.gateway}:/run/da:ro',
                       '-v', f'{self.directory / "dist"}:/usr/share/nginx/html:ro',
                       self.providers['nginx'], 'nginx', '-c', '/run/da/nginx.conf', '-g', 'daemon off;')
        self.ready()

    def ready(self):
        path = f'/api/v1/identity/tenants/{self.tenant}/session'
        authority = self.issuer / 'ca.crt'
        wait(lambda: probe(self.origin, path, authority) == 401, 'DA browser listener')
        if probe(self.origin, '/api/v1/da-host/config.json', authority) != 200:
            raise RuntimeError('DA public gateway config is not readable')

    def enable_oidc(self):
        directory = self.directory / 'idp'
        tls(directory, self.issuer, 'idp.localhost')
        client_id = 'web-fixture'
        client_secret, password, otp = (secrets.token_urlsafe(36) for _ in range(3))
        origin = f'https://idp.localhost:{self.idp_port}'
        issuer = origin + '/realms/device-access'
        callback = self.origin + '/api/v1/identity/oidc/callback'
        # Shared Keycloak LoA 2 flow shape from rss-mdm/hack/test-support/keycloak-totp.json.
        realm = json.loads(Path(__file__).with_name('keycloak-totp.json').read_text())
        realm.update(realm='device-access', enabled=True, sslRequired='all',
              clients=[dict(clientId=client_id, secret=client_secret, publicClient=False,
                            standardFlowEnabled=True, redirectUris=[callback],
                            attributes={'pkce.code.challenge.method': 'S256'})],
              users=[dict(username='employee', enabled=True, firstName='DA', lastName='Fixture',
                          email='employee@example.test', emailVerified=True,
                          credentials=[
                              dict(type='password', value=password, temporary=False),
                              dict(type='otp', userLabel='fixture', secretData=json.dumps(dict(value=otp)),
                                   credentialData=json.dumps(dict(
                                       digits=6, counter=0, period=30, algorithm='HmacSHA1', subType='totp'))),
                          ])])
        write(directory / 'realm.json', realm, 0o644)
        (directory / 'tls.key').chmod(0o644)
        mounts = [item for name in ('realm.json', 'tls.crt', 'tls.key')
                  for item in ('-v', f'{directory / name}:/opt/keycloak/data/import/{name}:ro')]
        self.container('idp', '-p', f'127.0.0.1:{self.idp_port}:{self.idp_port}', *mounts,
                       self.providers['keycloak'], 'start-dev', '--import-realm', '--http-enabled=false',
                       '--hostname=' + origin, f'--https-port={self.idp_port}',
                       '--https-certificate-file=/opt/keycloak/data/import/tls.crt',
                       '--https-certificate-key-file=/opt/keycloak/data/import/tls.key', alias='idp.localhost')
        wait(lambda: probe(origin, '/realms/device-access/.well-known/openid-configuration',
                           self.issuer / 'ca.crt') == 200, 'Keycloak', seconds=150)
        address = docker('inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
                         self.project + '-idp')
        for name in ('oidc-state', 'oidc-credential'):
            write(self.inputs / 'runtime' / name, secrets.token_bytes(32))
        self.config['oidc'] = dict(
            assurance_profiles=[dict(
                tenant_id=self.tenant, issuer=issuer, client_id=client_id, keycloak_totp=True,
            )], private_providers=[
                dict(tenant_id=self.tenant, issuer=issuer, client_id=client_id, cidrs=[address + '/32']),
            ], state_key_file=RUNTIME + '/oidc-state', active_credential_key='fixture',
            credential_keys={'fixture': RUNTIME + '/oidc-credential'},
            return_targets={'resume': self.origin + '/auth/resume'}, group_facts_max_age_seconds=300,
        )
        write(self.inputs / 'runtime/runtime.json', self.config)
        docker('stop', self.project + '-server')
        self.copy_inputs()
        docker('start', self.project + '-server')
        self.publish_config(True)
        self.ready()
        return dict(issuer=issuer, clientId=client_id, clientSecret=client_secret,
                    login='employee', password=password, otp=otp, callback=callback,
                    cert=str(directory / 'tls.crt'))

    def browser(self, idp=None):
        fixture = dict(origin=self.origin, tenant=self.tenant, management=self.management,
                       account=self.account, reader=self.reader, rp=RP_ID, idp=idp,
                       rpCallback=RP_CALLBACK, upstreamPort=self.upstream_port, managementCase=self.management_case,
                       cert=str(self.gateway / 'tls.crt'), ca=str(self.issuer / 'ca.crt'))
        env = {key: value for key, value in os.environ.items()
               if key not in {'DEBUG', 'DEBUG_FILE', 'NODE_DEBUG', 'PWDEBUG'}}
        env['RSS_DA_BROWSER_FIXTURE'] = str(self.directory / 'browser.json')
        env['NODE_EXTRA_CA_CERTS'] = str(self.issuer / 'ca.crt')
        write(Path(env['RSS_DA_BROWSER_FIXTURE']), fixture)
        result = subprocess.run(['node', str(Path(__file__).with_name('browser.mjs'))],
                                cwd=WEB, env=env, timeout=360)
        if result.returncode:
            raise RuntimeError('DA browser journey failed')

    def run(self):
        self.start()
        self.browser()
        self.browser(self.enable_oidc())
        # An interrupted upstream must not expose the query of a pending callback.
        docker('stop', self.project + '-server')
        # Docker can drop packets to the stopped container until Nginx's connect timeout.
        headers = {'Cache-Control': None, 'Referrer-Policy': None}
        status = probe(self.origin, '/api/v1/identity/oidc/callback?state=fixture-state&code=fixture-code',
                       self.issuer / 'ca.crt', timeout=70, headers=headers)
        if status not in (502, 504):
            raise RuntimeError(f'gateway did not report the upstream outage (status: {status})')
        if headers != {'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'}:
            raise RuntimeError('gateway outage did not protect the callback response')
        # Docker emits Nginx's stderr on its own stderr.
        result = subprocess.run(['docker', 'logs', self.project + '-gateway'],
                                capture_output=True, timeout=10, check=True)
        if any(token in result.stdout + result.stderr for token in (b'fixture-state', b'fixture-code')):
            raise RuntimeError('gateway logged a callback query')
        print(json.dumps(dict(phase='gateway-outage', status=status, callbackQuery='redacted',
                              callbackHeaders='protected')), flush=True)
        print(json.dumps(dict(server=self.manifest['image'], installer=self.manifest['installer']['image'])),
              flush=True)


def cleanup(project):
    unconfirmed = []
    try:
        stop_browser(project)
    except (OSError, RuntimeError, ValueError, subprocess.SubprocessError):
        unconfirmed.append('Chromium')
    for kind, args in (
        ('container', ('ps', '-aq')), ('volume', ('volume', 'ls', '-q')),
        ('network', ('network', 'ls', '-q')),
    ):
        owned = lambda: docker(*args, '--filter', f'label={LABEL}={project}').split()
        try:
            resources = owned()
            if resources:
                docker(kind, 'rm', *(['-f'] if kind == 'container' else []), *resources)
            if owned():
                unconfirmed.append(kind)
        except (OSError, RuntimeError, subprocess.SubprocessError):
            unconfirmed.append(kind)
    if unconfirmed:
        raise RuntimeError('cleanup unconfirmed: ' + ', '.join(unconfirmed))
    print(json.dumps(dict(phase='cleanup', result='passed')), flush=True)


def interrupted(*_args):
    raise InterruptedError('interrupted')


if __name__ == '__main__':
    signal.signal(signal.SIGTERM, interrupted)
    path = Path(sys.argv[2]).resolve()
    if not re.fullmatch(r'rss-web-da-[0-9a-f]{16}', path.name):
        raise SystemExit('invalid fixture directory')
    try:
        if sys.argv[1] == 'cleanup':
            cleanup(path.name)
        else:
            Fixture(path, Path(sys.argv[3]).resolve(), sys.argv[4]).run()
    except (RuntimeError, InterruptedError) as error:
        raise SystemExit(str(error)) from None
