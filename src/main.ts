import './style.css';
import {
  BungieApiError,
  clearToken,
  ensureToken,
  equipItem,
  fetchProfile,
  getDestinyAccounts,
  getStoredToken,
  handleOAuthCallback,
  setItemLockState,
  startOAuth,
  Token,
  DestinyAccount,
  transferItem,
} from './api';
import { AppConfig, clearLocalConfig, loadConfig, saveLocalConfig } from './config';
import {
  buildLockPlan,
  defaultOptions,
  DupeGroup,
  DupeOptions,
  findDuplicates,
  isProtected,
  loadTags,
  LockAction,
  saveTag,
  TagValue,
  Tags,
} from './dupes';
import { loadManifest, Manifest } from './manifest';
import { CharacterInfo, D2Item, extractCharacters, normalizeProfile } from './model';
import { loadStarside, starsideMatch, starsideMeta } from './starside';

let CFG: AppConfig;
let ACCOUNT: DestinyAccount | null = null;
let TOKEN: Token | null = null;
let MANIFEST: Manifest | null = null;
let ITEMS: D2Item[] = [];
let CHARACTERS: CharacterInfo[] = [];
let TAGS: Tags = loadTags();
let OPTS: DupeOptions = defaultOptions();
let GROUPS: DupeGroup[] = [];
let PLAN: LockAction[] = [];
let PLAN_SELECTED = new Set<string>();
let TAB: 'vault' | 'dupes' | 'plan' = 'vault';
let VIEW: 'dim' | 'flat' = 'dim';
let PAGE = 1;
let COLLAPSED = new Set<string>();
let COLLAPSED_BUCKETS = new Set<string>();
let EXPANDED_BUCKETS = new Set<string>();
let DETAIL_ID: string | null = null;
let DETAIL_POS = { x: 0, y: 0 };
let DRAG_ID: string | null = null;
let EXEC_LOG: string[] = [];
let FILTER = {
  owner: 'all',
  kind: 'all',
  q: '',
  onlyDupe: false,
  onlyUnlocked: false,
  onlyBest: false,
  sort: 'power',
  armorClass: 'all',
};

/** 武器 + 护甲 + 幽灵的核心装备槽（与 DIM 一致） */
const CORE_SLOTS = [
  1498876634, 2465295065, 953998645,
  3448274439, 3551918588, 14239492, 20886954, 1585787867,
  402891803,
];
const SLOT_LABELS: Record<number, string> = {
  1498876634: '动能', 2465295065: '能量', 953998645: '威能',
  3448274439: '头盔', 3551918588: '臂铠', 14239492: '胸甲',
  20886954: '腿甲', 1585787867: '职业', 402891803: '幽灵',
};
const BUCKET_ORDER = [
  ...CORE_SLOTS,
  427433529, 284967655, 1109561873, 2197472680, 375726501,
];

const $ = (id: string) => document.getElementById(id)!;
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] || c,
  );
const actionKey = (a: LockAction) => `${a.item.id}|${a.state}`;

function status(text: string, cls = ''): void {
  const el = $('status');
  el.textContent = text;
  el.className = 'status ' + cls;
}

function toast(msg: string): void {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout((el as any)._t);
  (el as any)._t = setTimeout(() => el.classList.remove('show'), 3600);
}

function charById(id: string): CharacterInfo | undefined {
  return CHARACTERS.find((c) => c.id === id);
}

function charLabel(id: string): string {
  return id === 'vault' ? '仓库' : charById(id)?.name || '角色';
}

function columns(): Array<{ key: string; label: string; sub: string; char?: CharacterInfo }> {
  return [
    { key: 'vault', label: '仓库', sub: 'VAULT' },
    ...CHARACTERS.map((c) => ({ key: c.id, label: c.className, sub: c.className.toUpperCase(), char: c })),
  ];
}

function columnOf(it: D2Item): string {
  return it.ownerId === 'vault' ? 'vault' : it.ownerId;
}

function bucketKey(it: D2Item): string {
  return it.bucketHash ? String(it.bucketHash) : it.category;
}

function bucketSort(a: string, b: string): number {
  const ia = BUCKET_ORDER.indexOf(Number(a));
  const ib = BUCKET_ORDER.indexOf(Number(b));
  if (ia >= 0 && ib >= 0) return ia - ib;
  if (ia >= 0) return -1;
  if (ib >= 0) return 1;
  return a.localeCompare(b);
}

function recompute(): void {
  GROUPS = findDuplicates(ITEMS, TAGS, OPTS);
  PLAN = buildLockPlan(GROUPS, TAGS, OPTS);
  PLAN_SELECTED = new Set(PLAN.map(actionKey));
}

function dupeIds(): Set<string> {
  return new Set(GROUPS.flatMap((g) => g.items.map((i) => i.id)));
}

function bestIds(): Set<string> {
  return new Set(GROUPS.map((g) => g.best.id));
}

async function init(): Promise<void> {
  CFG = await loadConfig();
  if (!CFG.apiKey || !CFG.clientId) {
    status('缺少凭证', 'err');
    showSettings();
    return;
  }
  try {
    const token = await handleOAuthCallback(CFG.clientId);
    if (token) TOKEN = token;
  } catch (e: any) {
    status('登录失败', 'err');
    toast(e.message || '登录回调失败');
  }
  if (getStoredToken()) {
    await loadAll();
  } else {
    showLogin();
  }

  $('btnLogin').onclick = () => startOAuth(CFG.clientId, CFG.redirectUri);
  $('btnHeroLogin').onclick = () => startOAuth(CFG.clientId, CFG.redirectUri);
  $('btnRefresh').onclick = () => loadAll(true);
  $('btnLogout').onclick = () => {
    clearToken();
    ACCOUNT = null;
    ITEMS = [];
    CHARACTERS = [];
    DETAIL_ID = null;
    showLogin();
    toast('已退出登录并清除本机令牌');
  };
  $('btnSettings').onclick = showSettings;
  $('sidebar').addEventListener('click', onSidebarClick);
  $('tabContent').addEventListener('click', onTabClick);
  $('tabContent').addEventListener('change', onTabChange);
  $('detail').addEventListener('click', onDetailClick);
  $('detail').addEventListener('change', onDetailChange);
  document.addEventListener('click', onDocumentClick);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && DETAIL_ID) {
      DETAIL_ID = null;
      renderDetail();
    }
  });
  initDragAndDrop();
}

function showLogin(): void {
  $('loginView').classList.remove('hidden');
  $('workbench').classList.add('hidden');
  $('detail').classList.add('hidden');
  $('btnLogin').classList.remove('hidden');
  $('btnRefresh').classList.add('hidden');
  $('btnLogout').classList.add('hidden');
  status('未登录');
}

async function loadAll(force = false): Promise<void> {
  try {
    status('加载中…');
    TOKEN = await ensureToken(CFG.clientId);
    if (!ACCOUNT) {
      const accounts = await getDestinyAccounts(TOKEN.membershipId, CFG.apiKey, TOKEN.accessToken);
      if (!accounts.length) throw new Error('未找到 Destiny 2 角色，请确认账号已绑定 Destiny 2');
      ACCOUNT = accounts[0];
    }
    status('读取 Manifest…');
    MANIFEST = await loadManifest(CFG.apiKey, (done, total, label) => {
      status(`Manifest ${done}/${total} · ${label}`);
    });
    if (!MANIFEST) return;
    status('读取 Starside 评级…');
    await loadStarside(import.meta.env.BASE_URL || '/LizD2/');
    status('读取库存…');
    const profile = await fetchProfile(ACCOUNT, CFG.apiKey, TOKEN.accessToken);
    ITEMS = normalizeProfile(profile, MANIFEST);
    CHARACTERS = extractCharacters(profile, MANIFEST);
    TAGS = loadTags();
    recompute();
    $('loginView').classList.add('hidden');
    $('workbench').classList.remove('hidden');
    $('btnLogin').classList.add('hidden');
    $('btnRefresh').classList.remove('hidden');
    $('btnLogout').classList.remove('hidden');
    status(`${ACCOUNT.displayName} · ${ITEMS.length} 件`, 'ok');
    render();
    if (force) toast('库存已刷新');
  } catch (e: any) {
    status('加载失败', 'err');
    toast(e.message || '加载失败，请检查凭证与 OAuth 回调配置');
    console.error(e);
  }
}

function render(): void {
  if (!MANIFEST) return;
  const vault = ITEMS.filter((i) => i.ownerId === 'vault').length;
  const dupes = dupeIds();
  const best = bestIds();
  const redundant = GROUPS.reduce((sum, g) => sum + g.items.length - 1, 0);
  $('stats').innerHTML = [
    ['总道具', ITEMS.length],
    ['仓库 / 角色', `${vault} / ${ITEMS.length - vault}`],
    ['重复组', GROUPS.length],
    ['可释放格数', redundant],
    ['拟锁定最优件', PLAN.filter((a) => a.state).length],
  ]
    .map(([label, val]) => `<div class="stat"><b>${esc(val)}</b><small>${esc(label)}</small></div>`)
    .join('');

  renderSidebar(dupes, best);
  if (TAB === 'vault') renderVault(dupes, best);
  else if (TAB === 'dupes') renderDupes();
  else renderPlan();
  renderDetail();
  refreshDropHints();
}

function renderSidebar(dupes: Set<string>, best: Set<string>): void {
  const vaultItems = ITEMS.filter((i) => i.ownerId === 'vault');
  const charCard = (c: CharacterInfo) => {
    const items = ITEMS.filter((i) => i.ownerId === c.id);
    const equipped = items.filter((i) => i.equipped);
    const avgPower = equipped.length
      ? Math.round(equipped.reduce((s, i) => s + i.power, 0) / equipped.length)
      : c.power;
    const dupeCount = items.filter((i) => dupes.has(i.id)).length;
    return `<div class="storeCard ${FILTER.owner === c.id ? 'active' : ''}" data-drop="char" data-char="${esc(c.id)}" data-act="side-focus" data-col="${esc(c.id)}">
      ${c.background ? `<div class="bg" style="background-image:url('${esc(c.background)}')"></div>` : ''}
      <div class="inner">
        ${c.emblem ? `<img class="emblem" src="${esc(c.emblem)}" alt="" />` : '<div class="emblem vaultIcon">🛡</div>'}
        <div class="meta"><b>${esc(c.className)}</b><small>Lv.${c.level} · ${items.length} 件${dupeCount ? ` · ${dupeCount} 重复` : ''}</small></div>
        <div class="power">${avgPower || ''}</div>
      </div>
      <div class="dropHint">＋ 拖入以转移到 ${esc(c.className)}</div>
    </div>`;
  };
  $('sidebar').innerHTML = `
    <div class="sideTitle"><b>角色 / 仓库</b><span>${CHARACTERS.length} 角色</span></div>
    <div class="storeCard ${FILTER.owner === 'vault' ? 'active' : ''}" data-drop="vault" data-act="side-focus" data-col="vault">
      <div class="inner">
        <div class="emblem vaultIcon">◆</div>
        <div class="meta"><b>仓库</b><small>${vaultItems.length} 件 · ${vaultItems.filter((i) => dupes.has(i.id)).length} 重复</small></div>
        <div class="power">${ITEMS.filter((i) => i.ownerId === 'vault').filter((i) => best.has(i.id)).length ? '★' : ''}</div>
      </div>
      <div class="dropHint">＋ 拖入以存入仓库</div>
    </div>
    ${CHARACTERS.map(charCard).join('')}
    <div class="sideDivider"></div>
    <div class="sideTitle"><b>快捷筛选</b></div>
    <div class="sideBtns">
      <button class="sideBtn ${FILTER.onlyDupe ? 'on' : ''}" data-act="side-toggle" data-f="onlyDupe"><span>只看重复装备</span><span class="num">${dupes.size}</span></button>
      <button class="sideBtn ${FILTER.onlyBest ? 'on' : ''}" data-act="side-toggle" data-f="onlyBest"><span>只看最优装备</span><span class="num">${best.size}</span></button>
      <button class="sideBtn ${FILTER.onlyUnlocked ? 'on' : ''}" data-act="side-toggle" data-f="onlyUnlocked"><span>只看未锁定</span><span class="num">${ITEMS.filter((i) => !i.locked).length}</span></button>
      <button class="sideBtn ${FILTER.kind === 'weapon' ? 'on' : ''}" data-act="side-kind" data-k="weapon"><span>武器</span><span class="num">${ITEMS.filter((i) => i.kind === 'weapon').length}</span></button>
      <button class="sideBtn ${FILTER.kind === 'armor' ? 'on' : ''}" data-act="side-kind" data-k="armor"><span>护甲</span><span class="num">${ITEMS.filter((i) => i.kind === 'armor').length}</span></button>
      <button class="sideBtn ${FILTER.kind === 'other' ? 'on' : ''}" data-act="side-kind" data-k="other"><span>其他</span><span class="num">${ITEMS.filter((i) => i.kind === 'other').length}</span></button>
    </div>
    <div class="sideDivider"></div>
    <div class="sideTitle"><b>功能</b></div>
    <div class="sideBtns">
      <button class="sideBtn ${TAB === 'vault' ? 'active' : ''}" data-act="side-tab" data-tab="vault"><span>仓库 / 装备</span><span class="num">${ITEMS.length}</span></button>
      <button class="sideBtn ${TAB === 'dupes' ? 'active' : ''}" data-act="side-tab" data-tab="dupes"><span>重复分组</span><span class="num">${GROUPS.length}</span></button>
      <button class="sideBtn ${TAB === 'plan' ? 'active' : ''}" data-act="side-tab" data-tab="plan"><span>锁定预演</span><span class="num">${PLAN.filter((a) => a.state).length}</span></button>
      <button class="sideBtn" data-act="side-refresh"><span>刷新库存</span><span class="num">↻</span></button>
    </div>
    <div class="sideFoot">拖拽道具到角色卡片可转移；拖到「已装备」槽位可直接装备。只能锁定/转移，绝不分解道具。</div>`;
}

function itemTile(i: D2Item, dupes: Set<string>, best: Set<string>, compact = false): string {
  const isDupe = dupes.has(i.id);
  const isBest = best.has(i.id);
  const cls = [
    compact ? 'tile' : 'item',
    `rarity-${Math.min(i.rarity, 7)}`,
    isDupe ? 'dupe' : '',
    isBest ? 'best' : '',
  ].join(' ');
  const title = `${i.name}\n${i.power ? `装等 ${i.power} · ` : ''}${i.category} · ${i.owner}${i.locked ? ' · 已锁定' : ''}\n拖拽到角色或装备槽`;
  return `<div class="${cls}" data-act="item" data-id="${esc(i.id)}" data-drag-id="${esc(i.id)}" draggable="true" title="${esc(title)}">
    <img class="icon" src="${esc(i.icon)}" loading="lazy" alt="" draggable="false" />
    ${i.locked ? '<span class="badge locked">🔒</span>' : ''}
    ${isBest ? '<span class="badge best">最优</span>' : isDupe ? '<span class="badge dupe">重复</span>' : ''}
    ${compact
      ? `<div class="tpower">${i.power || ''}</div>`
      : `<div class="name" title="${esc(i.name)}">${esc(i.name)}</div>
         <div class="power">${i.power || ''}</div>
         <div class="loc">${esc(i.owner)} · ${esc(i.category)}</div>`}
  </div>`;
}

function filterItems(dupes: Set<string>, best: Set<string>): D2Item[] {
  const q = FILTER.q.trim().toLowerCase();
  const filtered = ITEMS.filter((i) => {
    if (FILTER.owner !== 'all' && columnOf(i) !== FILTER.owner) return false;
    if (FILTER.kind !== 'all' && i.kind !== FILTER.kind) return false;
    if (FILTER.armorClass !== 'all' && i.kind === 'armor' && String(i.classType) !== FILTER.armorClass) return false;
    if (FILTER.onlyDupe && !dupes.has(i.id)) return false;
    if (FILTER.onlyBest && !best.has(i.id)) return false;
    if (FILTER.onlyUnlocked && i.locked) return false;
    if (q && !`${i.name} ${i.category} ${i.selectedPerks.join(' ')} ${TAGS[i.id] || ''}`.toLowerCase().includes(q)) {
      return false;
    }
    return true;
  });
  filtered.sort((a, b) => {
    if (FILTER.sort === 'name') return a.name.localeCompare(b.name);
    if (FILTER.sort === 'dupe') return Number(dupes.has(b.id)) - Number(dupes.has(a.id)) || b.power - a.power;
    return b.power - a.power;
  });
  return filtered;
}

function toolbarHtml(count: number, withOwner = false): string {
  return `<div class="toolbar">
    <div class="viewSwitch">
      <button class="btn sm ${VIEW === 'dim' ? 'primary' : ''}" data-act="view-dim">角色 / 部位</button>
      <button class="btn sm ${VIEW === 'flat' ? 'primary' : ''}" data-act="view-flat">平铺网格</button>
    </div>
    ${withOwner ? `<select data-f="owner"><option value="all">全部位置</option>${columns()
      .map((c) => `<option value="${esc(c.key)}" ${FILTER.owner === c.key ? 'selected' : ''}>${esc(c.label)}</option>`)
      .join('')}</select>` : ''}
    <select data-f="kind">
      <option value="all" ${FILTER.kind === 'all' ? 'selected' : ''}>全部类型</option>
      <option value="weapon" ${FILTER.kind === 'weapon' ? 'selected' : ''}>武器</option>
      <option value="armor" ${FILTER.kind === 'armor' ? 'selected' : ''}>护甲</option>
      <option value="other" ${FILTER.kind === 'other' ? 'selected' : ''}>其他</option>
    </select>
    <select data-f="armorClass">
      <option value="all" ${FILTER.armorClass === 'all' ? 'selected' : ''}>全部职业护甲</option>
      <option value="0" ${FILTER.armorClass === '0' ? 'selected' : ''}>泰坦护甲</option>
      <option value="1" ${FILTER.armorClass === '1' ? 'selected' : ''}>猎人护甲</option>
      <option value="2" ${FILTER.armorClass === '2' ? 'selected' : ''}>术士护甲</option>
      <option value="3" ${FILTER.armorClass === '3' ? 'selected' : ''}>通用护甲</option>
    </select>
    <input type="search" data-f="q" placeholder="搜索名称 / Perk / 标签" value="${esc(FILTER.q)}" />
    <select data-f="sort">
      <option value="power" ${FILTER.sort === 'power' ? 'selected' : ''}>按装等</option>
      <option value="name" ${FILTER.sort === 'name' ? 'selected' : ''}>按名称</option>
      <option value="dupe" ${FILTER.sort === 'dupe' ? 'selected' : ''}>重复优先</option>
    </select>
    <label class="check"><input type="checkbox" data-f="onlyDupe" ${FILTER.onlyDupe ? 'checked' : ''} />只看重复</label>
    <label class="check"><input type="checkbox" data-f="onlyUnlocked" ${FILTER.onlyUnlocked ? 'checked' : ''} />只看未锁</label>
    <span class="tiny">${count} 件</span>
  </div>`;
}

function renderVault(dupes: Set<string>, best: Set<string>): void {
  if (VIEW === 'dim') renderDimVault(dupes, best);
  else renderFlatVault(dupes, best);
}

function renderDimVault(dupes: Set<string>, best: Set<string>): void {
  const filtered = filterItems(dupes, best);
  const cols = columns();
  const colHtml = cols
    .map((col) => {
      const colItems = filtered.filter((i) => columnOf(i) === col.key);
      const colDupes = colItems.filter((i) => dupes.has(i.id)).length;
      const colCollapsed = COLLAPSED.has('col:' + col.key);
      const dropType = col.key === 'vault' ? 'vault' : 'char';

      // 角色专属「已装备」槽位条
      const equipStrip = col.char
        ? `<div class="equipHead"><span>已装备 · 拖到槽位直接装备</span><span>${colItems.filter((i) => i.equipped).length} 件</span></div>
           <div class="equipStrip">${CORE_SLOTS.map((slot) => {
             const eq = ITEMS.find((i) => i.ownerId === col.key && i.equipped && i.bucketHash === slot);
             const label = SLOT_LABELS[slot] || '';
             return `<div class="equipSlot ${eq ? 'filled rarity-' + Math.min(eq.rarity, 7) : 'emptyLabel'}"
               data-drop="equip" data-char="${esc(col.key)}" data-bucket="${slot}"
               ${eq ? `data-act="item" data-id="${esc(eq.id)}" data-drag-id="${esc(eq.id)}" draggable="true"` : ''}
               title="${eq ? esc(`${label}：${eq.name}（${eq.power}）\n拖出可转移，拖入可替换装备`) : esc(`${label}空槽 · 拖入装备`)}">
               ${eq ? `<img src="${esc(eq.icon)}" loading="lazy" alt="" draggable="false" /><span class="slotLabel">${esc(label)}</span>`
                    : `<span class="emptyLabel">${esc(label)}</span>`}
             </div>`;
           }).join('')}</div>`
        : '';

      const buckets = new Map<string, D2Item[]>();
      for (const it of colItems) {
        const k = bucketKey(it);
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k)!.push(it);
      }
      const sortedKeys = [...buckets.keys()].sort(bucketSort);
      const body = sortedKeys
        .map((k) => {
          const arr = buckets.get(k)!;
          const label = arr[0]?.category || k;
          const bk = `${col.key}|${k}`;
          const bCollapsed = COLLAPSED_BUCKETS.has(bk);
          const bExpanded = EXPANDED_BUCKETS.has(bk);
          const LIMIT = 24;
          const shown = bExpanded ? arr : arr.slice(0, LIMIT);
          const dupeCount = arr.filter((i) => dupes.has(i.id)).length;
          return `<div class="dimBucket" data-drop="${dropType}-bucket" data-char="${esc(col.key)}" data-bucket="${esc(k)}">
            <div class="dimBucketHead" data-act="dim-bucket" data-col="${esc(col.key)}" data-bucket="${esc(k)}">
              <b>${esc(label)}</b>
              <span>${arr.length} 件${dupeCount ? ` · <em class="dupeNum">${dupeCount} 重复</em>` : ''}</span>
              <span class="toggle">${bCollapsed ? '▸' : '▾'}</span>
            </div>
            ${bCollapsed ? '' : `<div class="grid tileGrid">${shown.map((i) => itemTile(i, dupes, best, true)).join('')}</div>
              ${arr.length > LIMIT ? `<button class="btn sm ghost dimMore" data-act="dim-more" data-col="${esc(col.key)}" data-bucket="${esc(k)}">${bExpanded ? '收起' : `显示全部 ${arr.length} 件`}</button>` : ''}`}
          </div>`;
        })
        .join('');

      return `<section class="dimCol ${FILTER.owner === col.key ? 'focused' : ''}" data-drop="${dropType}" data-char="${esc(col.key)}">
        <div class="dimColHead">
          <div class="dimColName" data-act="dim-focus" data-col="${esc(col.key)}" title="点击只看这一列"><b>${esc(col.label)}</b><small>${esc(col.sub)}</small></div>
          <div class="dimColMeta"><span>${colItems.length} 件</span>${colDupes ? `<span class="dupeNum">${colDupes} 重复</span>` : ''}<span class="toggle" data-act="dim-col-toggle" data-col="${esc(col.key)}">${colCollapsed ? '▸' : '▾'}</span></div>
        </div>
        ${colCollapsed ? '' : equipStrip + body || '<div class="tiny" style="padding:12px">无匹配道具</div>'}
      </section>`;
    })
    .join('');

  $('tabContent').innerHTML = toolbarHtml(filtered.length) + `<div class="dimLayout">${colHtml}</div>`;
  bindSearch();
}

function renderFlatVault(dupes: Set<string>, best: Set<string>): void {
  const filtered = filterItems(dupes, best);
  const perPage = 120;
  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage));
  const pageItems = filtered.slice((PAGE - 1) * perPage, PAGE * perPage);
  $('tabContent').innerHTML = toolbarHtml(filtered.length, true) +
    `<div class="grid">${pageItems.map((i) => itemTile(i, dupes, best, false)).join('')}</div>
    <div class="pager">
      <button class="btn sm" data-act="prev" ${PAGE <= 1 ? 'disabled' : ''}>上一页</button>
      <span>第 ${PAGE} / ${totalPages} 页</span>
      <button class="btn sm" data-act="next" ${PAGE >= totalPages ? 'disabled' : ''}>下一页</button>
    </div>`;
  bindSearch();
}

function bindSearch(): void {
  const qInput = $('tabContent').querySelector('input[data-f="q"]') as HTMLInputElement | null;
  if (qInput) {
    qInput.oninput = () => {
      FILTER.q = qInput.value;
      PAGE = 1;
      const pos = qInput.selectionStart;
      renderVault(dupeIds(), bestIds());
      const again = $('tabContent').querySelector('input[data-f="q"]') as HTMLInputElement | null;
      if (again) {
        again.focus();
        again.setSelectionRange(pos, pos);
      }
    };
  }
}

function renderDupes(): void {
  $('tabContent').innerHTML = `
    <div class="toolbar">
      <label class="check"><input type="checkbox" data-o="exact" ${OPTS.mode === 'exact' ? 'checked' : ''} />完全重复模式（含 Perk / 属性）</label>
      <label class="check"><input type="checkbox" data-o="ownerScope" ${OPTS.ownerScope === 'same' ? 'checked' : ''} />仅同位置内比对</label>
      <span class="tiny">${OPTS.mode === 'exact' ? '关闭后改为「同名提示」，同名称即归为一组' : '当前为同名提示，可能包含不同 Roll'}</span>
    </div>
    <div class="warnBox" style="margin-bottom:14px">
      判定口径移植自 DIM <code>dupes.ts</code>：武器按「名称（Adept 归一）+ 职业 + 稀有度 + 容器 + 已选 Perk」；
      护甲按「名称 + 职业 + 部位 + 基础属性签名」。每组绿色边框为推荐保留的最优件。
    </div>
    ${GROUPS.length
      ? GROUPS.map((g) => {
          const collapsed = COLLAPSED.has(g.key);
          return `<div class="groupCard">
            <div class="groupHead" data-act="toggle-group" data-key="${esc(g.key)}">
              <span><b>${esc(g.best.name)}</b> <span class="tiny">× ${g.items.length} · ${esc(g.best.category)} · ${esc(g.best.className)}</span></span>
              <span class="tiny">${collapsed ? '展开 ▾' : '收起 ▴'}</span>
            </div>
            ${collapsed ? '' : `<div class="groupBody">${g.items
              .map((it) => `<div class="miniItem ${it.id === g.best.id ? 'best' : ''}" data-act="item" data-id="${esc(it.id)}" data-drag-id="${esc(it.id)}" draggable="true">
                <img src="${esc(it.icon)}" loading="lazy" alt="" draggable="false" />
                <div class="n" title="${esc(it.name)}">${esc(it.name)}</div>
                <div class="m">${it.power} · ${esc(it.owner)}${it.locked ? ' · 🔒' : ''}${it.id === g.best.id ? ' · ★最优' : ''}</div>
                <div class="m">${esc(it.selectedPerks.slice(0, 2).join(' / '))}</div>
              </div>`)
              .join('')}</div>`}
          </div>`;
        }).join('')
      : '<div class="note">当前口径下没有发现重复装备，可以切换到「同名提示」看看相似 Roll。</div>'}`;
}

function renderPlan(): void {
  const locks = PLAN.filter((a) => a.state);
  const unlocks = PLAN.filter((a) => !a.state);
  const selected = locks.filter((a) => PLAN_SELECTED.has(actionKey(a))).length;
  $('tabContent').innerHTML = `
    <div class="planBox">
      <h3>最优装备自动锁定 · 预演清单</h3>
      <p class="tiny">仅锁定每组重复装备中评分最高的一件（Starside 档位 + 已装备 / 配装中 / 锁定 / 精铸 / 高装等优先）。
      默认<strong>不解锁任何已锁定装备</strong>，也绝不分解道具。</p>
      <div class="toolbar" style="margin:10px 0 0">
        <button class="btn sm" data-act="select-all">全选</button>
        <button class="btn sm" data-act="select-none">全不选</button>
        <label class="check"><input type="checkbox" data-o="unlockRedundant" ${OPTS.unlockRedundant ? 'checked' : ''} />同时解锁组内冗余重复件（需二次确认）</label>
        <span class="tiny">已勾选 ${selected} / ${locks.length} 件待锁定</span>
      </div>
    </div>
    <div class="warnBox" style="margin-bottom:14px">
      执行前会逐件调用 Bungie <code>SetLockState</code> 并回读校验。受保护装备（已装备、在配装中、异域、精铸、全彩、带标签）不会被解锁。
    </div>
    ${locks.length
      ? locks.map((a) => `<div class="planRow">
          <input type="checkbox" data-plan="${esc(actionKey(a))}" ${PLAN_SELECTED.has(actionKey(a)) ? 'checked' : ''} />
          <img src="${esc(a.item.icon)}" alt="" />
          <div class="info"><b>${esc(a.item.name)} <span class="tiny">${a.item.power} · ${esc(a.item.owner)}</span></b>
          <small>🔒 锁定 · ${esc(a.reason)}</small></div>
          <button class="btn sm" data-act="item" data-id="${esc(a.item.id)}">详情</button>
        </div>`).join('')
      : '<div class="note">没有需要新增锁定的最优件。</div>'}
    ${unlocks.length ? `<h3 style="margin:18px 0 8px;color:var(--red)">拟解锁的冗余件（${unlocks.length}）</h3>` : ''}
    ${unlocks.map((a) => `<div class="planRow">
          <input type="checkbox" data-plan="${esc(actionKey(a))}" ${PLAN_SELECTED.has(actionKey(a)) ? 'checked' : ''} />
          <img src="${esc(a.item.icon)}" alt="" />
          <div class="info"><b>${esc(a.item.name)} <span class="tiny">${a.item.power} · ${esc(a.item.owner)}</span></b>
          <small>🔓 解锁 · ${esc(a.reason)}</small></div>
          <button class="btn sm" data-act="item" data-id="${esc(a.item.id)}">详情</button>
        </div>`).join('')}
    <div style="margin-top:16px;display:flex;align-items:center;gap:12px;flex-wrap:wrap">
      <button class="btn primary" data-act="exec-plan" ${selected === 0 ? 'disabled' : ''}>确认执行所选 ${selected} 项</button>
      <span class="tiny">执行后自动刷新库存核对结果</span>
    </div>
    ${EXEC_LOG.length ? `<div class="note" style="margin-top:16px"><b>上次执行日志</b><ul>${EXEC_LOG.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>` : ''}`;
}

function openDetail(id: string, ev?: MouseEvent): void {
  DETAIL_ID = id;
  if (ev && typeof ev.clientX === 'number' && window.innerWidth > 700) {
    const x = Math.min(ev.clientX + 14, window.innerWidth - 410);
    const y = Math.min(ev.clientY + 14, window.innerHeight - 160);
    DETAIL_POS = { x: Math.max(10, x), y: Math.max(66, y) };
  } else {
    DETAIL_POS = {
      x: Math.max(10, window.innerWidth - 410),
      y: Math.min(90, Math.max(66, window.innerHeight - 600)),
    };
  }
  renderDetail();
}

function renderDetail(): void {
  const el = $('detail');
  if (!DETAIL_ID || !MANIFEST) {
    el.classList.add('hidden');
    return;
  }
  const it = ITEMS.find((x) => x.id === DETAIL_ID);
  if (!it) {
    el.classList.add('hidden');
    return;
  }
  const tag = TAGS[it.id];
  const group = GROUPS.find((g) => g.items.some((x) => x.id === it.id));
  const mf = MANIFEST;
  const stats = Object.entries(it.stats).sort((a, b) => Number(a[0]) - Number(b[0]));
  const maxStat = Math.max(100, ...stats.map(([, v]) => v));
  const sm = starsideMatch(it);
  const tier = sm?.rec?.tier || '';
  el.style.left = DETAIL_POS.x + 'px';
  el.style.top = DETAIL_POS.y + 'px';
  el.style.maxHeight = Math.max(220, window.innerHeight - DETAIL_POS.y - 12) + 'px';
  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="dHero rarity-${Math.min(it.rarity, 7)}">
      <button class="btn sm ghost dClose" data-act="close">✕</button>
      <img class="dHeroImg" src="${esc(it.icon)}" alt="" />
      <div class="dPower">${it.power || ''}</div>
      ${tier ? `<div class="dTier">Starside ${esc(tier)}</div>` : ''}
    </div>
    <div class="dBody">
      <div class="tiny">${esc(it.rarityName)} · ${esc(it.category)} · ${esc(it.className)}</div>
      <h2>${esc(it.name)}</h2>
      <div class="tiny dMeta">${esc(it.owner)}${it.equipped ? ' · 已装备' : ''}${it.inLoadout ? ' · 配装中' : ''}${it.masterwork ? ' · 精铸' : ''}${it.crafted ? ' · 可塑形' : ''}${it.locked ? ' · 🔒 已锁定' : ''}</div>
      <div class="dActions">
        <button class="btn sm ${it.locked ? '' : 'primary'}" data-act="toggle-lock">${it.locked ? '🔓 解锁' : '🔒 锁定'}</button>
        <label class="check"><input type="checkbox" data-tag="favorite" ${tag === 'favorite' ? 'checked' : ''} />收藏保护</label>
        <label class="check"><input type="checkbox" data-tag="keep" ${tag === 'keep' ? 'checked' : ''} />保留</label>
      </div>
      ${it.transferable ? `<div class="dMoveBox">
        <div class="lbl">快捷移动（也可直接拖拽道具）</div>
        <div class="dMoveRow">
          ${it.ownerId !== 'vault' ? `<button class="btn xs" data-act="quick-move" data-target="vault">存入仓库</button>` : ''}
          ${CHARACTERS.map((c) => {
            const canEquip = canEquipOn(it, c);
            const canTransfer = it.ownerId !== c.id;
            return `${canEquip ? `<button class="btn xs primary" data-act="quick-equip" data-char="${esc(c.id)}">装备到 ${esc(c.className)}</button>` : ''}
              ${canTransfer ? `<button class="btn xs" data-act="quick-move" data-target="${esc(c.id)}">转到 ${esc(c.className)}</button>` : ''}`;
          }).join('')}
        </div>
      </div>` : '<div class="tiny" style="margin-top:8px">此道具不可转移</div>'}
      ${group ? `<div class="sec"><h4>重复组 · ${group.items.length} 件</h4>
        <div class="note">${it.id === group.best.id ? '★ 此件为本组推荐保留的最优装备' : `本组推荐保留：${esc(group.best.name)}（${group.best.power} · ${esc(group.best.owner)}）`}</div>
        <div class="dGroupItems">${group.items
          .map((g) => `<button class="btn sm ${g.id === it.id ? 'primary' : ''}" data-act="item" data-id="${esc(g.id)}">${g.id === group.best.id ? '★ ' : ''}${esc(g.name)} · ${g.power}</button>`)
          .join('')}</div></div>` : ''}
      ${sm ? (() => {
        const names = ['枪管', '弹匣', 'Perk 1', 'Perk 2'];
        return `<div class="sec"><h4>Starside PvE 评级 · ${esc(sm.grade)} 档 <span class="tiny">${esc(sm.label)} · 命中 ${sm.hits}/4</span></h4>
          <div class="dRecList">${sm.rec.slots.slice(0, 4).map((opts, idx) =>
            `<div class="dRecRow ${sm.detail[idx] ? 'hit' : ''}"><span>${names[idx] || `槽位 ${idx + 1}`}${sm.detail[idx] ? ' ✓' : ''}</span><span>${esc((opts || []).join(' / ') || '不限')}</span></div>`
          ).join('')}</div>
          <div class="tiny" style="margin-top:6px">来自 <a href="https://starside.work/" target="_blank" rel="noopener">Starside</a>（CC BY-NC-SA 4.0）</div>
        </div>`;
      })() : ''}
      <div class="sec"><h4>特性 / Perk ${it.selectedPerks.length ? `<span class="tiny">${it.selectedPerks.length} 项</span>` : ''}</h4>
        ${it.perkSlots.length
          ? `<div class="dPerks">${it.perkSlots.map((p) => `<div class="dPerk">
              ${p.plugIcon ? `<img src="https://www.bungie.net${esc(p.plugIcon)}" alt="" loading="lazy" />` : '<span class="dPerkDot"></span>'}
              <div><small>${esc(p.category)}</small><b>${esc(p.selected)}</b></div>
            </div>`).join('')}</div>`
          : it.selectedPerks.length
            ? it.selectedPerks.map((p) => `<div class="perk sel">${esc(p)}</div>`).join('')
            : '<div class="tiny">无已选 Perk 数据</div>'}
      </div>
      <div class="sec"><h4>属性</h4>
        ${stats.length
          ? `<div class="dStats">${stats.map(([h, v]) =>
              `<div class="dStat"><span>${esc(mf.statName(h))}</span><div class="dBar"><i style="width:${Math.min(100, Math.round((v / maxStat) * 100))}%"></i></div><b>${v}</b></div>`
            ).join('')}</div>`
          : '<div class="tiny">无属性数据</div>'}
      </div>
      <div class="sec"><h4>安全说明</h4>
        <div class="tiny">本页面只能锁定 / 转移 / 装备，无法分解或销毁道具。${isProtected(it, TAGS, OPTS.protectTagged) ? '此件属于受保护范围，自动清理不会解锁它。' : ''}</div>
      </div>
    </div>`;
}

/* ---------- 拖拽与移动 ---------- */
function canEquipOn(it: D2Item, c: CharacterInfo): boolean {
  return it.equippable && it.transferable && (it.classType === 3 || it.classType === c.classType);
}

function canDropTo(el: HTMLElement, it: D2Item): boolean {
  const drop = el.dataset.drop;
  if (!drop || !it.transferable) return false;
  if (drop === 'vault' || drop === 'vault-bucket') return it.ownerId !== 'vault';
  const c = charById(el.dataset.char || '');
  if (!c) return false;
  if (drop === 'equip') {
    if (Number(el.dataset.bucket) !== it.bucketHash) return false;
    if (!canEquipOn(it, c)) return false;
    return !(it.ownerId === c.id && it.equipped);
  }
  if (drop === 'char' || drop === 'char-bucket') {
    if (it.ownerId === c.id) return false;
    if (drop === 'char-bucket' && Number(el.dataset.bucket) !== it.bucketHash) return false;
    return true;
  }
  return false;
}

function refreshDropHints(): void {
  if (!DRAG_ID) return;
  const it = ITEMS.find((x) => x.id === DRAG_ID);
  document.querySelectorAll<HTMLElement>('[data-drop]').forEach((el) => {
    el.classList.toggle('dropOk', !!it && canDropTo(el, it));
  });
}

function clearDragVisual(): void {
  DRAG_ID = null;
  document.body.classList.remove('dragging');
  document.querySelectorAll('.dropOk,.dragover').forEach((el) => el.classList.remove('dropOk', 'dragover'));
}

function initDragAndDrop(): void {
  document.addEventListener('dragstart', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-drag-id]');
    if (!t) return;
    DRAG_ID = t.dataset.dragId || null;
    if (e.dataTransfer) {
      e.dataTransfer.setData('text/plain', DRAG_ID || '');
      e.dataTransfer.effectAllowed = 'move';
    }
    document.body.classList.add('dragging');
    refreshDropHints();
  });
  document.addEventListener('dragover', (e) => {
    if (!DRAG_ID) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-drop]');
    const it = ITEMS.find((x) => x.id === DRAG_ID);
    if (!el || !it || !canDropTo(el, it)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    document.querySelectorAll('.dragover').forEach((x) => x.classList.remove('dragover'));
    el.classList.add('dragover');
  });
  document.addEventListener('drop', (e) => {
    if (!DRAG_ID) return;
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-drop]');
    const id = e.dataTransfer?.getData('text/plain') || DRAG_ID;
    const it = ITEMS.find((x) => x.id === id);
    clearDragVisual();
    if (!el || !it || !canDropTo(el, it)) return;
    e.preventDefault();
    if (el.dataset.drop === 'equip') void performMove(it, el.dataset.char!, true);
    else if (el.dataset.drop === 'vault') void performMove(it, 'vault', false);
    else void performMove(it, el.dataset.char!, false);
  });
  document.addEventListener('dragend', clearDragVisual);
}

function friendlyMoveError(err: any): string {
  const base = err?.message || String(err);
  if (err instanceof BungieApiError) {
    if ([19, 99, 101, 105].includes(err.code)) return '登录已过期，请重新登录后再试';
    return `Bungie 拒绝操作（${err.status}）：${err.message || base}。可能是目标背包已满、角色/槽位不兼容，或异域装备互斥。`;
  }
  if (/NetworkError|Failed to fetch/i.test(base)) return '无法连接 Bungie，请检查网络或 Origin Header 配置';
  return base;
}

async function performMove(it: D2Item, targetCharId: string | 'vault', equip: boolean): Promise<void> {
  if (!ACCOUNT || !TOKEN) return toast('请先登录');
  const targetName = charLabel(targetCharId);
  try {
    status(equip ? `装备 ${it.name}…` : `转移 ${it.name}…`);
    if (targetCharId !== 'vault' && it.ownerId !== targetCharId) {
      await transferItem(
        ACCOUNT,
        {
          itemId: it.id,
          itemHash: it.hash,
          quantity: it.quantity,
          sourceCharacterId: it.characterId,
          targetCharacterId: targetCharId,
        },
        CFG.apiKey,
        TOKEN.accessToken,
      );
      await new Promise((r) => setTimeout(r, 320));
    } else if (targetCharId === 'vault') {
      await transferItem(
        ACCOUNT,
        {
          itemId: it.id,
          itemHash: it.hash,
          quantity: it.quantity,
          sourceCharacterId: it.characterId,
          targetCharacterId: 'vault',
        },
        CFG.apiKey,
        TOKEN.accessToken,
      );
    }
    if (equip) {
      await equipItem(ACCOUNT, targetCharId, it.id, CFG.apiKey, TOKEN.accessToken);
      toast(`已装备 ${it.name} → ${targetName}`);
    } else {
      toast(`已转移 ${it.name} → ${targetName}`);
    }
    await loadAll(false);
  } catch (err: any) {
    status('操作失败', 'err');
    toast(friendlyMoveError(err));
    console.error(err);
  }
}

/* ---------- 事件处理 ---------- */
function onSidebarClick(e: Event): void {
  const target = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!target) return;
  const act = target.dataset.act;
  if (act === 'side-focus') {
    const col = target.dataset.col || 'all';
    FILTER.owner = FILTER.owner === col ? 'all' : col;
    PAGE = 1;
    render();
  } else if (act === 'side-toggle') {
    const key = target.dataset.f as 'onlyDupe' | 'onlyBest' | 'onlyUnlocked';
    FILTER[key] = !FILTER[key];
    PAGE = 1;
    render();
  } else if (act === 'side-kind') {
    const k = target.dataset.k || 'all';
    FILTER.kind = FILTER.kind === k ? 'all' : k;
    PAGE = 1;
    render();
  } else if (act === 'side-tab') {
    TAB = target.dataset.tab as any;
    PAGE = 1;
    render();
  } else if (act === 'side-refresh') {
    void loadAll(true);
  }
}

function onTabChange(e: Event): void {
  const el = e.target as HTMLInputElement;
  if (el.dataset.f) {
    const key = el.dataset.f as keyof typeof FILTER;
    (FILTER as any)[key] = el.type === 'checkbox' ? el.checked : el.value;
    PAGE = 1;
    renderVault(dupeIds(), bestIds());
    renderSidebar(dupeIds(), bestIds());
    refreshDropHints();
  } else if (el.dataset.o) {
    if (el.dataset.o === 'exact') OPTS.mode = el.checked ? 'exact' : 'loose';
    if (el.dataset.o === 'ownerScope') OPTS.ownerScope = el.checked ? 'same' : 'all';
    if (el.dataset.o === 'unlockRedundant') OPTS.unlockRedundant = el.checked;
    recompute();
    render();
  } else if (el.dataset.plan) {
    if (el.checked) PLAN_SELECTED.add(el.dataset.plan);
    else PLAN_SELECTED.delete(el.dataset.plan);
    renderPlan();
  }
}

function onTabClick(e: Event): void {
  const target = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!target) return;
  const act = target.dataset.act;
  if (act === 'item') {
    openDetail(target.dataset.id || '', e as MouseEvent);
  } else if (act === 'prev') {
    PAGE--;
    renderVault(dupeIds(), bestIds());
  } else if (act === 'next') {
    PAGE++;
    renderVault(dupeIds(), bestIds());
  } else if (act === 'toggle-group') {
    const key = target.dataset.key!;
    if (COLLAPSED.has(key)) COLLAPSED.delete(key);
    else COLLAPSED.add(key);
    renderDupes();
  } else if (act === 'view-dim' || act === 'view-flat') {
    VIEW = act === 'view-dim' ? 'dim' : 'flat';
    renderVault(dupeIds(), bestIds());
  } else if (act === 'dim-focus') {
    const col = target.dataset.col || 'all';
    FILTER.owner = FILTER.owner === col ? 'all' : col;
    render();
  } else if (act === 'dim-col-toggle') {
    const key = 'col:' + (target.dataset.col || '');
    if (COLLAPSED.has(key)) COLLAPSED.delete(key);
    else COLLAPSED.add(key);
    renderVault(dupeIds(), bestIds());
  } else if (act === 'dim-bucket') {
    const key = `${target.dataset.col}|${target.dataset.bucket}`;
    if (COLLAPSED_BUCKETS.has(key)) COLLAPSED_BUCKETS.delete(key);
    else COLLAPSED_BUCKETS.add(key);
    renderVault(dupeIds(), bestIds());
  } else if (act === 'dim-more') {
    const key = `${target.dataset.col}|${target.dataset.bucket}`;
    if (EXPANDED_BUCKETS.has(key)) EXPANDED_BUCKETS.delete(key);
    else EXPANDED_BUCKETS.add(key);
    renderVault(dupeIds(), bestIds());
  } else if (act === 'select-all') {
    PLAN_SELECTED = new Set(PLAN.map(actionKey));
    renderPlan();
  } else if (act === 'select-none') {
    PLAN_SELECTED.clear();
    renderPlan();
  } else if (act === 'exec-plan') {
    void executePlan();
  }
}

function onDetailChange(e: Event): void {
  const el = e.target as HTMLInputElement;
  if (!el.dataset.tag || !DETAIL_ID) return;
  const tag = el.dataset.tag as TagValue;
  TAGS = saveTag(DETAIL_ID, TAGS[DETAIL_ID] === tag ? undefined : tag);
  recompute();
  render();
}

function onDetailClick(e: Event): void {
  const target = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!target) return;
  const act = target.dataset.act;
  if (act === 'close') {
    DETAIL_ID = null;
    renderDetail();
  } else if (act === 'item') {
    openDetail(target.dataset.id || '', e as MouseEvent);
  } else if (act === 'quick-move' || act === 'quick-equip') {
    const it = ITEMS.find((x) => x.id === DETAIL_ID);
    if (!it) return;
    void performMove(it, target.dataset.target || target.dataset.char || 'vault', act === 'quick-equip');
  } else if (act === 'toggle-lock') {
    const it = ITEMS.find((x) => x.id === DETAIL_ID);
    if (!it || !ACCOUNT || !TOKEN) return;
    void (async () => {
      try {
        await setItemLockState(ACCOUNT!, it.characterId, it.id, !it.locked, CFG.apiKey, TOKEN!.accessToken);
        it.locked = !it.locked;
        recompute();
        render();
        toast(`${it.name} 已${it.locked ? '锁定' : '解锁'}`);
      } catch (err: any) {
        toast(friendlyMoveError(err));
      }
    })();
  }
}

function onDocumentClick(e: Event): void {
  if (!DETAIL_ID) return;
  const t = e.target as HTMLElement;
  if (t.closest('#detail') || t.closest('[data-act="item"]')) return;
  DETAIL_ID = null;
  renderDetail();
}

async function executePlan(): Promise<void> {
  if (!ACCOUNT || !TOKEN) return;
  const actions = PLAN.filter((a) => PLAN_SELECTED.has(actionKey(a)));
  if (!actions.length) return;
  const locks = actions.filter((a) => a.state).length;
  const unlocks = actions.length - locks;
  if (!confirm(`即将执行 ${locks} 件锁定、${unlocks} 件解锁。\n确认后逐件调用 Bungie API，不会分解任何道具。继续吗？`)) return;

  EXEC_LOG = [];
  let ok = 0;
  let fail = 0;
  for (const a of actions) {
    try {
      await setItemLockState(ACCOUNT, a.item.characterId, a.item.id, a.state, CFG.apiKey, TOKEN.accessToken);
      a.item.locked = a.state;
      ok++;
      EXEC_LOG.push(`✓ ${a.item.name} ${a.state ? '锁定' : '解锁'}`);
    } catch (err: any) {
      fail++;
      EXEC_LOG.push(`✗ ${a.item.name}: ${err.message || '失败'}`);
    }
  }
  await loadAll(false);
  TAB = 'plan';
  render();
  toast(`执行完成：成功 ${ok} 件，失败 ${fail} 件`);
}

function showSettings(): void {
  $('modal').classList.remove('hidden');
  $('modal').innerHTML = `<div class="modalCard">
    <h3>凭证设置</h3>
    <div class="note" style="margin-bottom:14px">
      当前 OAuth 回调地址：<code>${esc(CFG?.redirectUri || location.origin + '/LizD2/')}</code><br>
      需与 <a href="https://www.bungie.net/en/Application" target="_blank" rel="noopener">Bungie 应用门户</a> 中注册的 Redirect URL 完全一致（含末尾斜杠）；Client Type 选 Public，Origin Header 填 <code>https://hlz974.github.io</code>。若门户里填的地址与默认不同，可在下方覆盖。
    </div>
    <div class="note" style="margin-bottom:14px">
      Starside PvE 评级数据：${starsideMeta()
        ? `${Object.keys(starsideMeta()!.items).length} 把武器 · 更新于 ${esc(starsideMeta()!.updated)} · 版本 ${esc(starsideMeta()!.sourceVersion)}`
        : '未加载'}<br>
      来源：<a href="https://starside.work/" target="_blank" rel="noopener">starside.work</a> /
      <a href="https://github.com/20XIJI/destiny2-starside" target="_blank" rel="noopener">20XIJI/destiny2-starside</a>（CC BY-NC-SA 4.0）
    </div>
    <div class="field"><label>Bungie API Key</label><input id="cfgKey" placeholder="32 位 API Key" value="${esc(CFG?.apiKey || '')}" /></div>
    <div class="field"><label>OAuth Client ID</label><input id="cfgClient" placeholder="数字 Client ID" value="${esc(CFG?.clientId || '')}" /></div>
    <div class="field"><label>OAuth 回调地址（可选，默认与部署地址一致）</label><input id="cfgRedirect" placeholder="https://hlz974.github.io/LizD2/" value="${esc(CFG?.redirectUri || '')}" /></div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
      <button class="btn sm" id="cfgClear">清除本机覆盖</button>
      <button class="btn sm" id="cfgCancel">取消</button>
      <button class="btn primary sm" id="cfgSave">保存</button>
    </div>
  </div>`;
  $('cfgCancel').onclick = () => $('modal').classList.add('hidden');
  $('cfgClear').onclick = () => {
    clearLocalConfig();
    $('modal').classList.add('hidden');
    location.reload();
  };
  $('cfgSave').onclick = () => {
    const key = ($('cfgKey') as HTMLInputElement).value.trim();
    const client = ($('cfgClient') as HTMLInputElement).value.trim();
    const redirect = ($('cfgRedirect') as HTMLInputElement).value.trim();
    if (!key || !client) return toast('请填写 API Key 与 Client ID');
    saveLocalConfig(key, client, redirect);
    $('modal').classList.add('hidden');
    location.reload();
  };
}

init().catch((e) => {
  console.error(e);
  status('初始化失败', 'err');
  toast(e.message || '初始化失败');
});
