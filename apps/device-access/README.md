# RSS Device Access

独立 React + TypeScript + Ant Design 管理应用。生产提供精确 DA 设备管理、登录配置、企业配置和账户安全。

## 开发与演示

```sh
make prepare-contract
pnpm install --frozen-lockfile
pnpm dev:device-access:demo
# http://127.0.0.1:4328
# demo / demo；只读账号 reader / demo
```

演示使用与生产相同的页面、client 和 DA 契约，loopback mock 提供合成登录、配置、企业 RP 与明确故障。演示不调用真实设备或产生有效恢复材料。切换故障后手动重新读取；未知写只显式核对原回执，不自动重发。注册授权与撤销允许使用原编号明确重试，若原授权请求未到达，重试可能签发授权。


演示凭据只用于这个本地 HTTP 服务，不能用于任何正式宿主。demo 模式只允许 serve，禁止构建发布；生产入口不能导入 demo。

## 生产组合

```sh
pnpm build:device-access
```

产物为 `apps/device-access/dist`。独立 DA 通过同源 HTTPS 网关服务静态文件，并将 API 交给 DA 的浏览器 TLS listener。使用 `deploy/device-access/gateway.conf.template`，替换 `@DA_AUTHORITY@`（浏览器域名及非默认端口）、`@DA_UPSTREAM@`（上游地址和端口）及 `@DA_UPSTREAM_NAME@`（上游证书 DNS 名）。只读挂载前端产物到 `/usr/share/nginx/html`，将网关证书、私钥和上游 CA 分别放在 `/run/da/tls.crt`、`/run/da/tls.key` 和 `/run/da/upstream-ca.crt`。

将公开配置写入 `/run/da/config.json`，字段为 `canonicalOrigin`、`tenant` 和 `oidcEnabled`。前两项取自 `rss-da public-configuration` 的 `browserOrigin` 和 `tenant`，OIDC 开关与实际运行配置一致。配置和浏览器 origin 必须精确匹配，业务入口为 `/tenants/{tenant}/login`。OIDC 回调为 `/api/v1/identity/oidc/callback`，返回目标 `resume` 指向同源 `/auth/resume`。网关启用上游 TLS 验证，转发 Cookie 浏览器 API，并拒绝 Bearer 与 API Key。固定 DA 用网关的 TCP 地址计算登录和重新认证的来源额度，经同一网关的请求共享该来源额度。

## 实际接口范围

生产以正式 DA 设备 UUID 定位，读取组件/健康、配置诊断、报告历史及 PSSO 注册状态，管理绑定、因子重置、解绑、注册授权与撤销。配置支持租户默认和单设备覆盖，禁用设备覆盖会阻止默认配置回退；支持版本、CAS 发布、原回执和签名导出。企业 RP 与账户映射消费真实写接口；账户映射在独立宿主没有原回执入口，未知结果保持未知。

恢复材料支持独立输入精确 UUID 和版本，不依赖目录读取权限。披露使用设备、材料版本及用途绑定验证，最多显示 30 秒；隐藏、关闭、权限或身份改变即清除。响应丢失时只在原用途证明有效期间使用原编号恢复；失效后保留原结果未知。凭据授权及 Verify/Rotate 保留绑定代际和策略版本。设备自报与独立验证分别展示，服务端受理不能证明设备效果。

当前后端没有独立设备总目录、Scope/组编排、资产归属、设备 Passkey 目录或通用审计查询。设备定位不转换 MDM/Agent ID。PSSO 管理配置与注册状态消费当前接口。MDM 未登录原生 Web SSO 的后端准入前置缺口由 [#3431](https://dev.azure.com/shengming0923/rss/_workitems/edit/3431) 跟踪；当前不提供该登录入口，真实系统效果由 P9 验收。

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

用途 Cookie 由同源 Web Locks 独占协调，覆盖标签页和页面重载。用途验证保留服务端正式期限，发送前再次核对操作号与期限；普通配置发布先在同一锁内清理实际 Cookie。清理失败属于尚未发送，可以明确重试。需要 Web Locks 与 WebAuthn JSON 能力的操作在浏览器缺失能力时停止发送。业务 401 由现有会话 owner 查询 Identity；同一登录仍有效时保留原操作，真实会话失效时退出。UUID 字段统一规范化，RP ID、回调与其他自由文本保留原文。未知创建按精确对象锁定，并在未决操作列表保留回执坐标，其他对象可继续使用。

参考：[W3C Web Locks](https://www.w3.org/TR/web-locks/) 的同源排他锁与文档退出释放语义；[RFC 9562 §4](https://www.rfc-editor.org/rfc/rfc9562.html#section-4) 的 UUID 文本格式。

联邦用途回跳在异步读取配置和 Identity 之前取得同源租约，确认会话后交接到同一个 SecurityClient，保留至显式注册、移除或取消。现有五分钟 flow locator 只限制本地租约占用；实际用途与期限仍由服务端 Cookie 校验，不推导为管理写入的用途授权。普通写在途取消会等待该请求及其清理完成，再释放租约。不会持久化 Cookie、认证状态或额外回跳资料。
