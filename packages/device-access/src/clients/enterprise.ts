import {
  getApiV1TenantsByTenantDeviceAccessEnterpriseConfiguration as listEnterpriseConfigurations,
  getApiV1TenantsByTenantDeviceAccessEnterpriseConfigurationById as readEnterpriseConfiguration,
} from '@rss/api/da-operations'
import type { HttpTransport } from '@rss/api/identity'
import { allOf, queryParameters } from '@rss/api/mdm-query'
import type { ApplicationDirectoryClient } from '../client'
import { applicationDetail, applicationDirectory } from './directory'

export function createApplicationDirectoryClient(
  transport: HttpTransport,
  tenant: string,
): ApplicationDirectoryClient {
  return {
    applications(query, signal) {
      const selection = {
        limit: 100,
        ...query,
        filter: allOf("kind=='relying_party'", query.filter),
      }
      return listEnterpriseConfigurations(
        transport,
        { pathParams: { tenant }, query: queryParameters(selection), signal },
        (value) => applicationDirectory(value, selection),
      )
    },
    readApplication(record, signal) {
      return readEnterpriseConfiguration(
        transport,
        { pathParams: { tenant, id: record }, signal },
        (value) => applicationDetail(value, record),
      )
    },
  }
}
