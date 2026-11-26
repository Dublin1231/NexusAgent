# npm audit 例外清单（BE-104）

> 记录通过 `npm audit fix`（不使用 `--force`）后仍无法在当前依赖版本约束内自动修复的中低危漏洞。
> 当前高危（high / critical）漏洞：**0**。

| 包名 | 漏洞编号 | 等级 | 修复前/后状态 | 为何无法修复 | 影响面 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `@dicebear/core` (`<=9.4.2`) | [GHSA-gcr2-9v8m-gq45](https://github.com/advisories/GHSA-gcr2-9v8m-gq45) | `moderate`（中危） | 仍存在（1 个中危） | `package.json` 将 `@dicebear/core` 精确锁定为 `9.4.2`（无 `^`），而修复版本为 `9.4.3`，超出声明范围；`npm audit fix`（非 `--force`）不会跨声明范围升级。 | 仅前端 `src/utils/avatarGenerator.ts` 调用 `createAvatar(notionists, { seed, backgroundColor: ['transparent'] })` 生成 SVG Data URI 头像；未传入受漏洞影响的 `rotate` 选项，也未使用 `@dicebear/initials`，实际可利用影响极低。后续允许修改 `@dicebear/core` 范围至 `^9.4.3` 时即可消除。 |
