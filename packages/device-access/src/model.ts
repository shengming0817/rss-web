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

/** Trusted client classification: no credential registration/removal commit was dispatched. */
export class CredentialWriteNotDispatched extends Error {
  readonly reason: 'cancelled' | 'unsupported' | 'precondition' | 'busy'
  readonly original: unknown
  constructor(reason: 'cancelled' | 'unsupported' | 'precondition' | 'busy', original?: unknown) {
    super('credential_write_not_dispatched')
    this.name = 'CredentialWriteNotDispatched'
    this.reason = reason
    this.original = original
  }
}
