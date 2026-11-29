# RSS Device Access

独立 React + TypeScript + Ant Design 管理应用。生产提供企业 RP 目录与账户安全。

## 开发与演示

```sh
make prepare-contract
pnpm install --frozen-lockfile
pnpm dev:device-access:demo
# http://127.0.0.1:4328
# demo / demo；只读账号 reader / demo
```

演示提供计算机详情及快速查看，并在详情中展示资产归属、账号绑定、企业 Passkey、恢复材料和轮换。演示使用 loopback HTTP mock 服务，含合成登录、Cookie / CSRF、拒权、冲突、响应未知、过期和离线场景。页面不直接读写 fixtures；现有共享 session owner 仍持有认证状态。演示不调用真实设备或产生有效恢复材料。切换故障后手动重新读取；未知写只能查询原操作，不自动重发。

演示凭据只用于这个本地 HTTP 服务，不能用于任何正式宿主。demo 模式只允许 serve，禁止构建发布；生产入口不能导入 demo。

## 生产组合

```sh
pnpm build:device-access
```

产物为 `apps/device-access/dist`。独立 DA 通过同源 HTTPS 网关服务静态文件，并将 API 交给 DA 的浏览器 TLS listener。使用 `deploy/device-access/gateway.conf.template`，替换 `@DA_AUTHORITY@`（浏览器域名及非默认端口）、`@DA_UPSTREAM@`（上游地址和端口）及 `@DA_UPSTREAM_NAME@`（上游证书 DNS 名）。只读挂载前端产物到 `/usr/share/nginx/html`，将网关证书、私钥和上游 CA 分别放在 `/run/da/tls.crt`、`/run/da/tls.key` 和 `/run/da/upstream-ca.crt`。

将公开配置写入 `/run/da/config.json`，字段为 `canonicalOrigin`、`tenant` 和 `oidcEnabled`。前两项取自 `rss-da public-configuration` 的 `browserOrigin` 和 `tenant`，OIDC 开关与实际运行配置一致。配置和浏览器 origin 必须精确匹配，业务入口为 `/tenants/{tenant}/login`。OIDC 回调为 `/api/v1/identity/oidc/callback`，返回目标 `resume` 指向同源 `/auth/resume`。网关启用上游 TLS 验证，转发 Cookie 浏览器 API，并拒绝 Bearer 与 API Key。固定 DA 用网关的 TCP 地址计算登录和重新认证的来源额度，经同一网关的请求共享该来源额度。

## 实际接口范围

生产提供企业 RP 目录、精确只读详情和账户 WebAuthn。RP 目录消费固定 DA 候选的 Cookie 凭据、筛选、排序、字段投影与游标。共享会话控制器持有 Cookie 会话及 CSRF 过渡。真实计算机目录、绑定、配置编排和设备操作是完整管理台 [#2925](https://dev.azure.com/shengming0923/rss/_workitems/edit/2925) 的交付范围，现有显式 demo 支持这些交互的演示。

## 验证

`make ci` 汇总所有检查并包含 DA 类型、测试、生产构建与 demo 泄漏扫描。新测试覆盖公开 DTO、跨对象拒绝、唯一会话、请求代次、未知写锁定、浏览器认证取消和实际 loopback HTTP Cookie/CSRF 接缝。真实设备验收独立记录。

在安装 Docker、Python 3 和 OpenSSL 后，用 `pnpm exec playwright install chromium` 准备浏览器。候选 revision 与原始契约校验值见 [DA 契约 pin](../../contracts/da/source.json)。可取得该 revision 的发布产物，或在对应的 `rss-mdm` checkout 运行 `python3 hack/release.py --product da --output /absolute/output --git-auth-header-file /private/azure-header`，使用输出下包含 `candidate.json`、`http-contract.json`、`deployment/` 及 server/installer OCI 归档的 DA 目录。

升级固定候选时，从选定发布更新 `contracts/da/source.json` 的 revision 与原始 `http-contract.json` SHA-256。在 `rss-web` 根目录从同一份契约重建已提交的浏览器投影。

```sh
DEVICE_ACCESS_CANDIDATE=/absolute/da-candidate node --input-type=module <<'JS'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { contractSha256, projectDaContract, readContractPin } from './scripts/contract-source.mjs'

const bytes = await readFile(join(process.env.DEVICE_ACCESS_CANDIDATE, 'http-contract.json'))
const pin = await readContractPin(undefined, 'da')
if (contractSha256(bytes) !== pin.sha256) throw new Error('DA contract pin mismatch')
const projection = projectDaContract(JSON.parse(bytes.toString()))
await writeFile('contracts/da/http-browser.json', JSON.stringify(projection, null, 2) + '\n')
JS
pnpm generate:contracts
```

固定 DA 的 Web 验收使用 `DEVICE_ACCESS_CANDIDATE=/absolute/da-candidate pnpm test:device-access:browser`。runner 使用候选安装器、隔离的 PostgreSQL、真实 Chromium 和 Keycloak。清理失败时，可用 `pnpm test:device-access:browser --cleanup <输出的临时目录>` 重新确认清理。

上游参考：React v19.2.0 `packages/use-sync-external-store/src/useSyncExternalStoreShimClient.js`、Ant Design 6.0.0 `components/modal/Modal.tsx`；W3C WebAuthn Level 3（2026-08-25）§5.1.8–§5.1.10。不复制认证器密码学。
