# LizD2 · Destiny 2 仓库道具管理

纯静态 GitHub Pages 应用，无需自建服务器。定位为可替代 DIM 的仓库管理工具：**DIM 风格角色/装备布局** / **拖拽转移与装备** / **重复装备提示** / **最优装备自动锁定**。

## 功能

- 完整照搬 DIM 桌面布局：顶部一排角色 / 仓库卡片（徽章背景、等级、装等、仓库容量 1300 格进度条），下方按「武器 / 护甲 / 通用 / 其他」分类，每个部位一行、与顶部角色卡严格同列对齐
- 每个角色格里是「已装备 1 格 + 背包小格」，仓库格全是小格；道具可**拖拽**到角色卡 / 背包格（转移）、仓库格（存入仓库）、已装备格（转移并直接装备），也可在详情弹窗侧边动作栏点击快捷移动/装备
- 点击道具在**鼠标位置**弹出 DIM 风格详情弹窗：稀有度配色 + 侧边动作栏（移动/装备/锁定/标签），含插槽图标、Starside 评级与推荐 Perk 逐列对照、属性进度条、重复组切换
- 通过 Bungie OAuth 登录，直接读取仓库（Vault）与三个角色的全部道具、Perk、基础属性、装等、锁定/装备/配装状态
- Manifest（简体中文 `zh-chs`）下载并缓存到浏览器 IndexedDB，按版本增量更新
- 重复判定移植自 DIM `dupes.ts`：武器按「名称（Adept 归一）+ 职业 + 稀有度 + 容器 + 已选 Perk」，护甲按「名称 + 职业 + 部位 + 基础属性签名」；支持切换「同名提示」与「仅同位置比对」
- 武器评分接入 [Starside](https://starside.work/) 开源 PvE 购物清单：按枪管/弹匣/Perk1/Perk2 四列匹配度分档（S/A/B/C），优先锁定真正符合 God Roll 的那件；详情面板展示推荐 Perk 与评级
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

## 数据与署名

- Starside 购物清单来自 [20XIJI/destiny2-starside](https://github.com/20XIJI/destiny2-starside)，整理数据采用 CC BY-NC-SA 4.0。运行 `npm run update:starside` 可同步最新清单到 `public/data/starside-shopping.json`。
- 重复判定与锁定保护规则参考 [DestinyItemManager/DIM](https://github.com/DestinyItemManager/DIM) 与 [DIM-tagger](https://github.com/Eazywood0320/DIM-tagger)。

## 安全边界

- OAuth 令牌仅保存在浏览器 `localStorage`，可随时点「退出」清除
- Bungie API 不允许第三方程序分解或销毁道具，本应用止步于锁定/解锁、转移/装备与标签管理
- 转移与装备调用 Bungie 官方 `TransferItem` / `EquipItem`（按职业与槽位做兼容性校验，写操作串行排队并间隔 220ms），失败时显示 Bungie 原始错误说明
- 预演 + 二次确认 + 受保护规则（已装备、在配装中、异域、精铸、可塑形、带标签）防止误操作
