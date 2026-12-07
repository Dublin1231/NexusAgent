# Magpie 0.1.4651 资源占位

本目录目前没有真实 Magpie 二进制。`SHA256SUMS` 是空占位文件，故意不登记任何文件；
`verifyMagpieResources()` 会以 `MANIFEST_EMPTY` 拒绝，避免“空目录校验通过”。

真实资源落地时：

1. 放入官方 release `v0.1.4651` 的文件，例如 `magpie-cli-windows-amd64.exe`
   （104,743,936 bytes，SHA256 `d100a3a5bec1ab5d5978da66193f84d04ee1396f1f2f598df7d2903129445b28`，
   证据见 `docs/MAGPIE_EMBED_SPIKE.md` §16.2）。
2. 用官方 `SHA256SUMS` 原始字节覆盖本目录的占位文件，不要增删换行。
3. 删除本 README，否则校验会把它判为未登记的多余文件。
4. 运行 `verifyMagpieResources()` 通过后，再由 BE-402 的 GatewayManager 启动 Magpie。

注意：此处只做 SHA256 完整性校验，不做 `SHA256SUMS.sig` 的 ed25519 验签。
