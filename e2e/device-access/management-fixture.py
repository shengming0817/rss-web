"""Legal existing DA registration and publication; no tested writes, receipts or effects are seeded.

ref: fixed rss-mdm credential_owners/registration.rs and device-access-http foundation fixtures.
"""
import base64
from datetime import datetime,timezone
import hashlib
import json
from pathlib import Path
import subprocess
import time
from uuid import uuid4

def seed(fixture):
    tenant,instance=fixture.tenant,fixture.instance
    actor=json.loads((fixture.inputs/'business.json').read_text())['principal']
    device,policy,version=(str(uuid4()) for _ in range(3))
    root=fixture.directory/'management'
    root.mkdir(mode=0o700)
    def openssl(*args):
        return subprocess.run(['openssl',*map(str,args)],capture_output=True,check=True,timeout=15).stdout
    identity='urn:rss:da:device:v1:'+instance+':'+tenant+':'+base64.urlsafe_b64encode(device.encode()).decode().rstrip('=')
    marker=bytes.fromhex('020101')+bytes([4,13])+b'rss-da-device'+bytes([4,7])+b'fixture'
    marker=bytes([0x30,len(marker)])+marker
    extensions=root/'leaf.conf'
    extensions.write_text('basicConstraints=critical,CA:false\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\nsubjectAltName=URI:'+identity+'\n1.3.6.1.4.1.37476.9000.64.1=DER:'+marker.hex(':')+'\n')
    openssl('req','-new','-newkey','rsa:2048','-nodes','-subj','/CN=rss-da-device','-keyout',root/'leaf.key','-out',root/'leaf.csr')
    (root/'leaf.key').chmod(0o600)
    openssl('x509','-req','-in',root/'leaf.csr','-CA',fixture.issuer/'ca.crt','-CAkey',fixture.issuer/'ca.key','-set_serial',str(uuid4().int),'-days','1','-sha256','-extfile',extensions,'-out',root/'leaf.pem')
    paths=dict(leaf=str(root/'leaf.pem'),root=str(fixture.issuer/'ca.crt'),identity=identity)
    certificate = openssl('x509', '-in', paths['leaf'], '-outform', 'DER')
    issuer = openssl('x509', '-in', paths['root'], '-outform', 'DER')
    public = openssl('x509', '-in', paths['leaf'], '-pubkey', '-noout')
    public_file = root / 'leaf-public.pem'
    public_file.write_bytes(public)
    spki = openssl('pkey', '-pubin', '-in', public_file, '-outform', 'DER')
    csr = openssl('req', '-in', Path(paths['leaf']).with_name('leaf.csr'), '-outform', 'DER')
    facts = dict(line.split('=', 1) for line in openssl('x509', '-in', paths['leaf'], '-noout', '-dates', '-serial').decode().splitlines())
    dates = [int(datetime.strptime(facts[key], '%b %d %H:%M:%S %Y %Z').replace(tzinfo=timezone.utc).timestamp()) for key in ('notBefore', 'notAfter')]
    fingerprint = hashlib.sha256(certificate).hexdigest()
    public_digest = hashlib.sha256(spki).hexdigest()
    grant, credential, issuance, operation = [str(uuid4()) for _ in range(4)]
    metadata = dict(purpose='da_device', service_id=instance, tenant=tenant, profile='rss.da.device.v1', identity=paths['identity'], issuer=list(hashlib.sha256(issuer).digest()), fingerprint=list(bytes.fromhex(fingerprint)), spki=list(bytes.fromhex(public_digest)), serial=list(bytes.fromhex(facts['serial'])), not_before=dates[0], not_after=dates[1], provisioner='rss-da-device')
    receipt = dict(serviceId=instance, tenant=tenant, deviceId=device, credential=credential, issuanceId=issuance, operationId=operation)
    configuration = dict(enabled=True,selfEnrollment=True,role=None,windows=dict(kind='rss_factor',accounts=['local']),mac=None)
    publication = dict(id=policy, revision=1, version=version, target=dict(kind='tenant_default'), enabled=True, managedFields=[], configuration=configuration)
    frozen = dict(kind='device_access', configuration=configuration, publication=publication,fieldAuthority={})
    frozen_bytes = json.dumps(frozen, separators=(',', ':'), sort_keys=True).encode()
    def q(value):
        return "'" + str(value).replace("'", "''") + "'"
    def doc(value):
        return q(json.dumps(value, separators=(',', ':'))) + '::jsonb'
    t = q(tenant)
    sql = ["BEGIN", f"SELECT set_config('rss.tenant_id',{t},true)",f"SELECT set_config('rss.execution_epoch','{fixture.config['installation']['epoch']}',true)",
           f"INSERT INTO rss_da.certificate_grants(certificate_purpose,tenant_id,id,operation_id,source,actor,instance,device,secret_digest,request_digest,state,expires_at) VALUES('da_device',{t},{q(grant)},{q(grant)},'administrator',{q(actor)},{q(instance)},{q(device)},repeat('0',64),repeat('1',64),'consumed',clock_timestamp()+interval '1 hour')",
           f"INSERT INTO rss_da.devices(tenant_id,id,channel,certificate_grant_id,state,purpose,epoch) VALUES({t},{q(device)},NULL,{q(grant)},'active','da_device',{q(uuid4())})",
           f"INSERT INTO rss_da.credentials(tenant_id,id,device,purpose,channel,locator,state) VALUES({t},{q(credential)},{q(device)},'da_device',NULL,{q(fingerprint)},'active')",
           f"INSERT INTO rss_da.certificate_issuances(tenant_id,id,grant_id,operation_id,request_digest,authority_digest,csr,spki,identity,profile,not_before,not_after,state,certificate_chain,metadata,fingerprint,activation_operation,activation_digest,activation_result,credential) VALUES({t},{q(issuance)},{q(grant)},{q(operation)},repeat('1',64),{q(hashlib.sha256(issuer).hexdigest())},decode({q(csr.hex())},'hex'),{q(public_digest)},{q(paths['identity'])},'{{}}',{dates[0]},{dates[1]},'issued',{doc([base64.b64encode(certificate).decode()])},{doc(metadata)},{q(fingerprint)},{q(operation)},repeat('3',64),{doc(dict(kind='da_device',receipt=receipt))},{q(credential)})",
           f"INSERT INTO rss_da.policies(tenant_id,id,revision,current_version,version_number,state,definition,author,updated_at) VALUES({t},{q(policy)},1,{q(version)},1,'enabled',{doc(publication)},{doc(dict(principal=actor,instance=instance))},{int(time.time())})",
           f"INSERT INTO rss_da.policy_versions(tenant_id,id,policy,number,action_kind,frozen,fingerprint) VALUES({t},{q(version)},{q(policy)},1,'device_access',{doc(frozen)},decode({q(hashlib.sha256(frozen_bytes).hexdigest())},'hex'))", 'COMMIT']
    fixture.sql(';'.join(sql)+';')
    return dict(device=device,policy=policy,version=version,principal=actor,instance=instance)
