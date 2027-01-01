# LizD2 · Destiny 2 仓库道具管理

纯静态 GitHub Pages 应用，无需自建服务器。核心功能：**仓库道具总览** / **重复装备提示** / **最优装备锁定预演与批量执行**。

## 功能

- 通过 Bungie OAuth 登录，直接读取仓库（Vault）与三个角色的全部道具、Perk、基础属性、装等、锁定/装备/配装状态
- Manifest（简体中文 `zh-chs`）下载并缓存到浏览器 IndexedDB，按版本增量更新
- 重复判定移植自 DIM `dupes.ts`：武器按「名称（Adept 归一）+ 职业 + 稀有度 + 容器 + 已选 Perk」，护甲按「名称 + 职业 + 部位 + 基础属性签名」；支持切换「同名提示」与「仅同位置比对」
- 重复分组视图高亮每组最优件，并统计可释放格数
- 「锁定预演」先列出拟锁定清单与理由，勾选确认后才逐件调用 `SetLockState`；默认不解锁任何已锁定装备，绝不分解道具
- 支持本地标签（收藏保护 / 保留）与单件锁定/解锁

## 部署

推送到 `main` 后，`.github/workflows/deploy.yml` 自动构建并发布到 GitHub Pages：
https://hlz974.github.io/LizD2/

## Bungie 应用门户配置（首次必做）

本应用使用 **Public OAuth Client**，无需 `client_secret`。在 https://www.bungie.net/en/Application 中：

1. OAuth Client Type：`Public`
2. Redirect URL：`https://hlz974.github.io/LizD2/`
3. Origin Header：`https://hlz974.github.io`

保存后等待生效（Bungie 可能需要几分钟）。`public/config.json` 中的 `apiKey` 与 `clientId` 属于 Public Client 公开凭证，可在页面「设置」中用本机 localStorage 覆盖。

## 本地开发

```bash
npm install
npm run dev
```

注意：Bungie 只允许一个精确匹配的 Redirect URL，因此本地调试的回调也会跳转到已注册的 Pages 地址；开发完成后可直接在 Pages 上验证。

## 安全边界

- OAuth 令牌仅保存在浏览器 `localStorage`，可随时点「退出」清除
- Bungie API 不允许第三方程序分解或销毁道具，本应用止步于锁定/解锁与标签管理
- 预演 + 二次确认 + 受保护规则（已装备、在配装中、异域、精铸、可塑形、带标签）防止误操作
