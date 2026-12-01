import * as api from '@rss/api/da-operations'
import * as schemas from '@rss/api/da-schemas'
import type { HttpTransport } from '@rss/api/identity'
import { queryParameters, type DirectoryQuery } from '@rss/api/mdm-query'
import type {
  BindingInput,
  ConfigurationChange,
  CredentialPolicy,
  CredentialRequest,
  EnterpriseChange,
  GrantRequest,
  Credential,
} from './model'
import { challenge } from './clients/security'
import type { Challenge } from './clients/security'
import {
  canonicalConfiguration,
  canonicalBinding,
  canonicalEnterprise,
  canonicalEnterpriseId,
  canonicalPolicy,
  canonicalCredential,
  canonicalUuid as uuid,
} from './model'
import { same } from './model/decode'
export interface SecurityClient {
  federated(): boolean
  list(signal: AbortSignal): Promise<Credential[]>
  register(label: string, signal: AbortSignal): Promise<Credential>
  remove(id: string, signal: AbortSignal): Promise<void>
  reauthenticate(signal: AbortSignal): Promise<void>
  prove(
    operationId: string,
    begin: (signal: AbortSignal) => Promise<Challenge>,
    signal: AbortSignal,
  ): Promise<number>
  authorized<T>(operationId: string, signal: AbortSignal, work: () => Promise<T>): Promise<T>
  ordinary<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T>
  cancel(owner?: AbortSignal): Promise<void>
}
export function createManagementClient(transport: HttpTransport, tenant: string) {
  tenant = uuid(tenant)
  return {
    configurations: (query: DirectoryQuery, signal: AbortSignal) =>
      api.getApiV1TenantsByTenantDaAdminConfigurations(transport, {
        pathParams: { tenant },
        query: queryParameters(query),
        signal,
      }),
    configuration: (id: string, signal: AbortSignal) => {
      id = uuid(id)
      return api.getApiV1TenantsByTenantDaAdminConfigurationsById(
        transport,
        { pathParams: { tenant, id }, signal },
        (value) => {
          same(value.id, id)
          return value
        },
      )
    },
    configurationVersions: (id: string, cursor: string | null, signal: AbortSignal) => {
      id = uuid(id)
      return api.getApiV1TenantsByTenantDaAdminConfigurationsByIdVersions(transport, {
        pathParams: { tenant, id },
        query: { limit: 100, ...(cursor ? { cursor } : {}) },
        signal,
      })
    },
    configurationOperation: (
      id: string,
      expected: { object: string; version: string; revision: number },
      signal: AbortSignal,
    ) =>
      api.getApiV1TenantsByTenantDaAdminConfigurationOperationsById(
        transport,
        { pathParams: { tenant, id: uuid(id) }, signal },
        (value) => {
          same(value.id, expected.object)
          same(value.version, expected.version)
          same(value.revision, expected.revision)
          return value
        },
      ),
    publish: (body: ConfigurationChange, signal: AbortSignal) => {
      body = canonicalConfiguration(body)
      return api.postApiV1TenantsByTenantDeviceAccessConfigurations(
        transport,
        { pathParams: { tenant }, body, signal },
        (value) => {
          same(value.id, body.publication.id)
          same(value.version, body.publication.version)
          same(value.revision, body.expectedRevision + 1)
          return value
        },
      )
    },
    configurationChallenge: (body: ConfigurationChange, signal: AbortSignal) => {
      body = canonicalConfiguration(body)
      return api.postApiV1TenantsByTenantDeviceAccessConfigurationsStepUp(
        transport,
        { pathParams: { tenant }, body, signal },
        challenge,
      )
    },
    configurationDiagnostics: (device: string, signal: AbortSignal) => {
      device = uuid(device)
      return api.getApiV1TenantsByTenantDaAdminDevicesByDeviceConfiguration(transport, {
        pathParams: { tenant, device },
        signal,
      })
    },
    inventory: (device: string, signal: AbortSignal) => {
      device = uuid(device)
      return api.getApiV1TenantsByTenantDaAdminDevicesByDeviceInventory(transport, {
        pathParams: { tenant, device },
        signal,
      })
    },
    status: (device: string, signal: AbortSignal) => {
      device = uuid(device)
      return api.getApiV1TenantsByTenantDaAdminDevicesByDeviceStatus(transport, {
        pathParams: { tenant, device },
        signal,
      })
    },
    reports: (
      device: string,
      kind: 'status' | 'application',
      cursor: string | null,
      signal: AbortSignal,
    ) => {
      device = uuid(device)
      return api.getApiV1TenantsByTenantDaAdminDevicesByDeviceReports(transport, {
        pathParams: { tenant, device },
        query: { kind, limit: 100, ...(cursor ? { cursor } : {}) },
        signal,
      })
    },
    platformConfiguration: (device: string, signal: AbortSignal) => {
      device = uuid(device)
      return api.getApiV1TenantsByTenantApplePlatformSsoConfiguration(transport, {
        pathParams: { tenant },
        query: { deviceId: device },
        signal,
      })
    },
    platformStatus: (device: string, bindingId: string | null, signal: AbortSignal) => {
      device = uuid(device)
      bindingId = bindingId === null ? null : uuid(bindingId)
      return api.getApiV1TenantsByTenantApplePlatformSsoStatus(
        transport,
        {
          pathParams: { tenant },
          query: { deviceId: device, ...(bindingId ? { bindingId } : {}) },
          signal,
        },
        (value) => {
          same(value.device, device)
          same(value.binding, bindingId)
          return value
        },
      )
    },
    bindings: (device: string, query: DirectoryQuery, signal: AbortSignal) => {
      device = uuid(device)
      return api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccess(transport, {
        pathParams: { tenant, device },
        query: queryParameters(query),
        signal,
      })
    },
    binding: (device: string, id: string, signal: AbortSignal) => {
      device = uuid(device)
      id = uuid(id)
      return api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessBindingsById(
        transport,
        { pathParams: { tenant, device, id }, signal },
        (value) => {
          same(value.device, device)
          same(value.id, id)
          return value
        },
      )
    },
    changeBinding: (device: string, id: string, body: BindingInput, signal: AbortSignal) => {
      device = uuid(device)
      id = uuid(id)
      body = canonicalBinding(body)
      return api.putApiV1TenantsByTenantDevicesByDeviceDeviceAccessBindingsById(
        transport,
        { pathParams: { tenant, device, id }, body, signal },
        (value) => {
          same(value.device, device)
          same(value.id, id)
          same(value.operationId, body.operationId)
          same(value.revision, body.expectedRevision + 1)
          if (body.action.kind === 'put') {
            same(value.instance, body.action.instance)
            same(value.principal, body.action.principal)
            same(value.policy, body.action.policy)
          }
          return value
        },
      )
    },
    bindingChallenge: (device: string, id: string, body: BindingInput, signal: AbortSignal) => {
      device = uuid(device)
      id = uuid(id)
      body = canonicalBinding(body)
      return api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessBindingsByIdStepUp(
        transport,
        { pathParams: { tenant, device, id }, body, signal },
        challenge,
      )
    },
    bindingOperation: (device: string, id: string, signal: AbortSignal) => {
      device = uuid(device)
      id = uuid(id)
      return api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessOperationsById(
        transport,
        { pathParams: { tenant, device, id }, signal },
        (value) => {
          same(value.device, device)
          same(value.operationId, id)
          return value
        },
      )
    },
    execution: (device: string, id: string, signal: AbortSignal) => {
      device = uuid(device)
      id = uuid(id)
      return api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessOperationsByIdExecution(
        transport,
        {
          pathParams: { tenant, device, id },
          signal,
        },
      )
    },
    offboarding: (device: string, id: string, signal: AbortSignal) => {
      device = uuid(device)
      id = uuid(id)
      return api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessOperationsByIdOffboarding(
        transport,
        {
          pathParams: { tenant, device, id },
          signal,
        },
      )
    },
    materials: (device: string, query: DirectoryQuery, signal: AbortSignal) => {
      device = uuid(device)
      return api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessMaterials(transport, {
        pathParams: { tenant, device },
        query: queryParameters(query),
        signal,
      })
    },
    materialChallenge: (
      device: string,
      id: string,
      version: number,
      operationId: string,
      signal: AbortSignal,
    ) => {
      device = uuid(device)
      id = uuid(id)
      operationId = uuid(operationId)
      return api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessMaterialsByIdVersionsByVersionStepUp(
        transport,
        { pathParams: { tenant, device, id, version }, body: { operationId }, signal },
        challenge,
      )
    },
    reveal: (
      device: string,
      id: string,
      version: number,
      operationId: string,
      signal: AbortSignal,
    ) => {
      device = uuid(device)
      id = uuid(id)
      operationId = uuid(operationId)
      return api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessMaterialsByIdVersionsByVersionSecret(
        transport,
        { pathParams: { tenant, device, id, version }, body: { operationId }, signal },
        (value) => {
          same(value.material.id, id)
          same(value.material.version, version)
          same(value.material.binding.device, device)
          same(value.material.binding.subject.kind, 'rss_login')
          return value
        },
      )
    },
    credentialPolicy: (device: string, version: string, signal: AbortSignal) => {
      device = uuid(device)
      version = uuid(version)
      return api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessCredentialPoliciesByVersion(
        transport,
        { pathParams: { tenant, device, version }, signal },
        (value) => {
          same(value.device, device)
          same(value.version, version)
          return value
        },
      )
    },
    publishCredentialPolicy: (device: string, body: CredentialPolicy, signal: AbortSignal) => {
      device = uuid(device)
      body = canonicalPolicy(body)
      return api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessCredentialPolicies(
        transport,
        {
          pathParams: { tenant, device },
          body,
          signal,
        },
        (value) => {
          same(value.id, body.id)
          same(value.version, body.version)
          same(value.revision, body.revision)
          same(value.device, device)
          return value
        },
      )
    },
    requestCredential: (device: string, body: CredentialRequest, signal: AbortSignal) => {
      device = uuid(device)
      body = canonicalCredential(body)
      return api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessCredentialOperations(
        transport,
        {
          pathParams: { tenant, device },
          body,
          signal,
        },
        (value) => {
          same(value.device, device)
          for (const key of [
            'operationId',
            'bindingId',
            'bindingGeneration',
            'policyVersion',
            'action',
            'replaces',
          ] as const)
            same(value.request[key], body[key])
          return value
        },
      )
    },
    credentialOperation: (device: string, id: string, signal: AbortSignal) => {
      device = uuid(device)
      id = uuid(id)
      return api.getApiV1TenantsByTenantDevicesByDeviceDeviceAccessCredentialOperationsById(
        transport,
        { pathParams: { tenant, device, id }, signal },
        (value) => {
          same(value.device, device)
          same(value.request.operationId, id)
          return value
        },
      )
    },
    enterprise: (query: DirectoryQuery, signal: AbortSignal) =>
      api.getApiV1TenantsByTenantDeviceAccessEnterpriseConfiguration(transport, {
        pathParams: { tenant },
        query: queryParameters(query),
        signal,
      }),
    enterpriseDetail: (id: string, signal: AbortSignal) => {
      id = canonicalEnterpriseId(id)
      return api.getApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationById(
        transport,
        { pathParams: { tenant, id }, signal },
        (value) => {
          same(value.id, id)
          return value
        },
      )
    },
    changeEnterprise: (body: EnterpriseChange, signal: AbortSignal) => {
      body = canonicalEnterprise(body)
      return api.postApiV1TenantsByTenantDeviceAccessEnterpriseConfiguration(
        transport,
        { pathParams: { tenant }, body, signal },
        (value) => {
          const id =
            value.kind === 'relying_party'
              ? `rp:${value.value.id}`
              : value.kind === 'subject'
                ? `subject:${value.value.provider}:${value.value.person.principal}`
                : `windows:${value.value.bindingId}`
          const detail = { id, ...value }
          if (
            !schemas.getApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationByIdResponse.validateRoot(
              detail,
            )
          )
            throw new Error('Invalid enterprise record')
          same(value.kind, body.configuration.kind)
          const requested = body.configuration
          if (value.kind === 'relying_party' && requested.kind === 'relying_party')
            same(value.value.id, requested.id)
          if (value.kind === 'subject' && requested.kind === 'subject') {
            same(value.value.provider, requested.provider)
            same(value.value.person.instance, requested.person.instance)
            same(value.value.person.principal, requested.person.principal)
          }
          if (value.kind !== 'windows_key') same(value.value.revision, body.expectedRevision + 1)
          return detail
        },
      )
    },
    enterpriseChallenge: (body: EnterpriseChange, signal: AbortSignal) => {
      body = canonicalEnterprise(body)
      return api.postApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationStepUp(
        transport,
        { pathParams: { tenant }, body, signal },
        challenge,
      )
    },
    applicationOperation: (
      operationId: string,
      expected: { object: string; revision: number },
      signal: AbortSignal,
    ) => {
      operationId = uuid(operationId)
      return api.getApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationOperationsByOperationId(
        transport,
        { pathParams: { tenant, operationId }, signal },
        (value) => {
          same(value.operationId, operationId)
          same(value.applicationId, expected.object)
          same(value.revision, expected.revision)
          return value
        },
      )
    },
    grant: (body: GrantRequest, signal: AbortSignal) => {
      body = { ...body, operationId: uuid(body.operationId) }
      return api.postApiV1TenantsByTenantDaGrants(
        transport,
        { pathParams: { tenant }, body, signal },
        (value) => {
          same(value.operationId, body.operationId)
          return value
        },
      )
    },
    recoverRegistration: (id: string, body: GrantRequest, signal: AbortSignal) => {
      id = uuid(id)
      body = { ...body, operationId: uuid(body.operationId) }
      return api.postApiV1TenantsByTenantDaDevicesByIdRegistrationRecoveryGrants(
        transport,
        {
          pathParams: { tenant, id },
          body,
          signal,
        },
        (value) => {
          same(value.operationId, body.operationId)
          same(value.device, id)
          return value
        },
      )
    },
    revokeRegistration: (device: string, operationId: string, signal: AbortSignal) => {
      device = uuid(device)
      operationId = uuid(operationId)
      return api.postApiV1TenantsByTenantDaDevicesByDeviceRegistrationRevoke(
        transport,
        {
          pathParams: { tenant, device },
          body: { operationId },
          signal,
        },
        (value) => {
          same(value.operationId, operationId)
          same(value.device, device)
          same(value.tenant, tenant)
          return value
        },
      )
    },
    exportConfiguration: (
      body: api.postApiV1TenantsByTenantDaConfigurationsContract.Body.Root,
      signal: AbortSignal,
    ) =>
      api.postApiV1TenantsByTenantDaConfigurations(transport, {
        pathParams: { tenant },
        body,
        signal,
      }),
    exportOperation: (operation: string, signal: AbortSignal) => {
      operation = uuid(operation)
      return api.getApiV1TenantsByTenantDaConfigurationOperationsByOperation(transport, {
        pathParams: { tenant, operation },
        signal,
      })
    },
    templates: (
      operation: string,
      query: api.getApiV1TenantsByTenantDaConfigurationOperationsByOperationTemplatesContract.Input['query'],
      signal: AbortSignal,
    ) => {
      operation = uuid(operation)
      return api.getApiV1TenantsByTenantDaConfigurationOperationsByOperationTemplates(
        transport,
        { pathParams: { tenant, operation }, query, signal },
        (value) => {
          same(value.operation, operation)
          return value
        },
      )
    },
    offboardingIdentity: (
      device: string,
      id: string,
      body: api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessOperationsByIdOffboardingIdentityContract.Body.Root,
      signal: AbortSignal,
    ) => {
      device = uuid(device)
      id = uuid(id)
      return api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessOperationsByIdOffboardingIdentity(
        transport,
        { pathParams: { tenant, device, id }, body, signal },
        (value) => {
          same(value.operation.operationId, id)
          return value
        },
      )
    },
    offboardingIdp: (
      device: string,
      id: string,
      body: api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessOperationsByIdOffboardingIdpContract.Body.Root,
      signal: AbortSignal,
    ) => {
      device = uuid(device)
      id = uuid(id)
      return api.postApiV1TenantsByTenantDevicesByDeviceDeviceAccessOperationsByIdOffboardingIdp(
        transport,
        { pathParams: { tenant, device, id }, body, signal },
        (value) => {
          same(value.operation.operationId, id)
          if (!value.operation.idp.some((target) => target.id === body.target))
            throw new Error('Mismatched offboarding target')
          return value
        },
      )
    },
  }
}
export type DeviceAccessClient = ReturnType<typeof createManagementClient>
export {
  createSecurityClient,
  claimOperationCookie,
  type OperationCookieLease,
} from './clients/security'
export type { Challenge } from './clients/security'
