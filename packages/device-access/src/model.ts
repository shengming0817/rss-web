import { uuid as decodeUuid } from './model/decode'
export function canonicalUuid(value: unknown): string {
  try {
    return decodeUuid(value)
  } catch (error) {
    throw new WriteNotDispatched('precondition', error)
  }
}
const uuid = canonicalUuid
import type * as api from '@rss/api/da-operations'
export type Publication = api.getApiV1TenantsByTenantDaAdminConfigurationsByIdContract.Output
export type ConfigurationChange =
  api.postApiV1TenantsByTenantDeviceAccessConfigurationsContract.Body.Root
export type Binding =
  api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessBindingsByIdContract.Output
export type BindingInput =
  api.putApiV1TenantsByTenantDevicesByDeviceDeviceAccessBindingsByIdContract.Body.Root
export type Material =
  api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessMaterialsByIdVersionsByVersionSecretContract.Response.Material
export type CredentialPolicy =
  api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessCredentialPoliciesContract.Body.Root
export type CredentialRequest =
  api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessCredentialOperationsContract.Body.Root
export type CredentialOperation =
  api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessCredentialOperationsByIdContract.Output
export type EnterpriseChange =
  api.postApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationContract.Body.Root
export type EnterpriseDetail =
  api.getApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationByIdContract.Output
export type GrantRequest = api.postApiV1TenantsByTenantDaGrantsContract.Body.Root
export interface Credential {
  id: string
  label: string
}
export interface Page<T> {
  items: T[]
  nextCursor: string | null
}
export class CapabilityUnavailable extends Error {
  readonly capability: string
  constructor(capability: string) {
    super('capability_unavailable')
    this.capability = capability
    this.name = 'CapabilityUnavailable'
  }
}

/** Trusted client classification: no business mutation was dispatched. */
export class WriteNotDispatched extends Error {
  readonly reason: 'cancelled' | 'unsupported' | 'precondition' | 'busy' | 'expired'
  readonly original: unknown
  constructor(
    reason: 'cancelled' | 'unsupported' | 'precondition' | 'busy' | 'expired',
    original?: unknown,
  ) {
    super('write_not_dispatched')
    this.name = 'WriteNotDispatched'
    this.reason = reason
    this.original = original
  }
}

/** Canonicalize only contract UUID fields; RP IDs, subjects and callbacks keep their exact text. */
export function canonicalConfiguration(body: ConfigurationChange): ConfigurationChange {
  const p = body.publication
  return {
    ...body,
    operationId: uuid(body.operationId),
    publication: {
      ...p,
      id: uuid(p.id),
      version: uuid(p.version),
      configuration: {
        ...p.configuration,
        mac: p.configuration.mac
          ? {
              ...p.configuration.mac,
              passwordProvider:
                p.configuration.mac.passwordProvider === null
                  ? null
                  : uuid(p.configuration.mac.passwordProvider),
            }
          : null,
      },
      target:
        p.target.kind === 'device' ? { ...p.target, device: uuid(p.target.device) } : p.target,
    },
  }
}
export function canonicalBinding(body: BindingInput): BindingInput {
  const a = body.action
  if (a.kind !== 'put') return { ...body, operationId: uuid(body.operationId) }
  const account = a.account.kind === 'existing' ? a.account.account : null
  return {
    ...body,
    operationId: uuid(body.operationId),
    action: {
      ...a,
      instance: uuid(a.instance),
      principal: uuid(a.principal),
      policy: uuid(a.policy),
      account: account
        ? {
            kind: 'existing',
            account:
              account.platform === 'macos'
                ? { ...account, generatedUid: uuid(account.generatedUid) }
                : {
                    ...account,
                    authority:
                      account.authority.kind === 'entra'
                        ? {
                            ...account.authority,
                            tenantId: uuid(account.authority.tenantId),
                            objectId: uuid(account.authority.objectId),
                          }
                        : account.authority,
                  },
          }
        : a.account,
    },
  }
}
export function canonicalEnterprise(body: EnterpriseChange): EnterpriseChange {
  const c = body.configuration
  return {
    ...body,
    operationId: uuid(body.operationId),
    configuration:
      c.kind === 'subject'
        ? {
            ...c,
            provider: uuid(c.provider),
            person: { instance: uuid(c.person.instance), principal: uuid(c.person.principal) },
          }
        : c,
  }
}
export function canonicalEnterpriseId(id: string) {
  if (!id.startsWith('subject:')) return id
  const parts = id.split(':')
  if (parts.length !== 3) throw new WriteNotDispatched('precondition')
  const [, provider, principal] = parts
  return `subject:${uuid(provider)}:${uuid(principal)}`
}
export function canonicalPolicy(body: CredentialPolicy): CredentialPolicy {
  return {
    ...body,
    id: uuid(body.id),
    version: uuid(body.version),
    device: uuid(body.device),
    operation:
      'binding' in body.operation
        ? { ...body.operation, binding: uuid(body.operation.binding) }
        : body.operation,
  }
}
export function canonicalCredential(body: CredentialRequest): CredentialRequest {
  return {
    ...body,
    operationId: uuid(body.operationId),
    bindingId: uuid(body.bindingId),
    policyVersion: uuid(body.policyVersion),
    replaces: body.replaces === null ? null : uuid(body.replaces),
  }
}
