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
let COLLAPSED = new Set<string>();
let COLLAPSED_CATS = new Set<string>();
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
};

/** 人物背包每行装备件数：0 = 自动铺满（DIM 默认），1~12 = 固定列数 */
const COLS_KEY = 'lizd2_cols';
const ADMIN_IDS = new Set(['33562182']);

function loadCols(): number {
  const n = Number(localStorage.getItem(COLS_KEY) || 0);
  return Number.isInteger(n) && n >= 0 && n <= 12 ? n : 0;
}

function applyCols(): void {
  const el = $('tabContent');
  const root = document.documentElement;
  if (ITEM_COLS > 0) {
    // 角色列宽随之变化，顶部角色卡与下方桶行仍严格同列对齐
    root.style.setProperty('--char-col',
      `calc(${ITEM_COLS} * (var(--item-size) + var(--item-margin)) + 12px)`);
    el.style.setProperty('--item-cols', String(ITEM_COLS));
    el.classList.add('fixed-cols');
  } else {
    root.style.removeProperty('--char-col');
    el.style.removeProperty('--item-cols');
    el.classList.remove('fixed-cols');
  }
}

let ITEM_COLS = loadCols();

/** 仅管理员（按 Bungie membershipId 识别）可见凭证与管理信息 */
function isAdmin(): boolean {
  return Boolean(
    (TOKEN && ADMIN_IDS.has(String(TOKEN.membershipId))) ||
    (ACCOUNT && ADMIN_IDS.has(String(ACCOUNT.destinyMembershipId))),
  );
}

/** DIM 的桶分类顺序：武器 → 护甲 → 通用 → 其他 */
const CATEGORIES: Array<{ key: string; label: string; en: string; buckets: number[] }> = [
  { key: 'weapons', label: '武器', en: 'WEAPONS', buckets: [1498876634, 2465295065, 953998645, 1508874123] },
  { key: 'armor', label: '护甲', en: 'ARMOR', buckets: [3448274439, 3551918588, 14239492, 20886954, 1585787867] },
  { key: 'general', label: '通用', en: 'GENERAL', buckets: [402891803, 427433529, 284967655, 1109561873, 2197472680, 375726501, 3285420914] },
  { key: 'other', label: '其他', en: 'OTHER', buckets: [] },
];
const BUCKET_ORDER = CATEGORIES.flatMap((c) => c.buckets);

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

function stores(): Array<{ key: string; label: string; char?: CharacterInfo }> {
  return [
    ...CHARACTERS.map((c) => ({ key: c.id, label: c.className, char: c })),
    { key: 'vault', label: '仓库' },
  ];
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
  applyCols();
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

  const search = $('search') as HTMLInputElement;
  search.oninput = () => {
    FILTER.q = search.value;
    render();
  };
  $('chkDupe').onchange = (e) => { FILTER.onlyDupe = (e.target as HTMLInputElement).checked; render(); };
  $('chkBest').onchange = (e) => { FILTER.onlyBest = (e.target as HTMLInputElement).checked; render(); };
  $('chkUnlocked').onchange = (e) => { FILTER.onlyUnlocked = (e.target as HTMLInputElement).checked; render(); };
  $('selKind').onchange = (e) => { FILTER.kind = (e.target as HTMLSelectElement).value; render(); };
  document.querySelector('.dimNav')!.addEventListener('click', onNavClick);
  $('dimHeader').addEventListener('click', onHeaderClick);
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
  $('btnLogin').textContent = 'Bungie 登录';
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
    const vaultCount = ITEMS.filter((i) => i.ownerId === 'vault').length;
    status(`${ACCOUNT.displayName} · ${ITEMS.length} 件`, 'ok');
    $('dimHeader').style.setProperty('--dim-cols',
      `74px repeat(${CHARACTERS.length}, calc(var(--char-col) + var(--col-pad) * 2)) minmax(260px, 1fr)`);
    $('tabContent').style.setProperty('--dim-cols',
      `74px repeat(${CHARACTERS.length}, calc(var(--char-col) + var(--col-pad) * 2)) minmax(260px, 1fr)`);
    $('dimHeader').title = `仓库占用 ${vaultCount} / 1300`;
    render();
    if (force) toast('库存已刷新');
  } catch (e: any) {
    const msg = e?.message || '加载失败，请检查凭证与 OAuth 回调配置';
    if (/过期|重新登录|authorization|expired|invalid|token/i.test(msg)) clearToken();
    status(`加载失败：${msg}`, 'err');
    $('status').title = msg;
    $('btnRefresh').classList.remove('hidden');
    $('btnLogin').classList.remove('hidden');
    $('btnLogin').textContent = '重新登录';
    toast(msg);
    console.error(e);
  }
}

function render(): void {
  if (!MANIFEST) return;
  const dupes = dupeIds();
  const best = bestIds();
  $('navDupes').textContent = GROUPS.length ? `(${GROUPS.length})` : '';
  $('navPlan').textContent = PLAN.filter((a) => a.state).length ? `(${PLAN.filter((a) => a.state).length})` : '';
  document.querySelectorAll<HTMLElement>('.navBtn').forEach((b) =>
    b.classList.toggle('active', b.dataset.nav === TAB));
  ($('chkDupe') as HTMLInputElement).checked = FILTER.onlyDupe;
  ($('chkBest') as HTMLInputElement).checked = FILTER.onlyBest;
  ($('chkUnlocked') as HTMLInputElement).checked = FILTER.onlyUnlocked;
  ($('selKind') as HTMLSelectElement).value = FILTER.kind;

  renderHeader(dupes, best);
  if (TAB === 'vault') renderInventory(dupes, best);
  else if (TAB === 'dupes') renderDupes();
  else renderPlan();
  renderDetail();
  refreshDropHints();
}

function renderHeader(dupes: Set<string>, best: Set<string>): void {
  const vaultItems = ITEMS.filter((i) => i.ownerId === 'vault');
  const vaultDupes = vaultItems.filter((i) => dupes.has(i.id)).length;
  const vaultBest = vaultItems.filter((i) => best.has(i.id)).length;
  const pct = Math.min(100, Math.round((vaultItems.length / 1300) * 100));

  const headHtml = stores()
    .map((s) => {
      if (s.key === 'vault') {
        return `<div class="storeHead ${FILTER.owner === 'vault' ? 'focused' : ''}" data-drop="vault"
          data-act="head-focus" data-col="vault" title="仓库 ${vaultItems.length} / 1300 格">
          <div class="shade"></div>
          <div class="inner">
            <div class="emblem vaultIcon">◆</div>
            <div class="meta"><b>仓库</b><small>${vaultItems.length} 件${vaultDupes ? ` · ${vaultDupes} 重复` : ''}${vaultBest ? ` · ${vaultBest} 最优` : ''}</small></div>
            <div class="power">${vaultItems.length}</div>
          </div>
          <div class="cap"><i style="width:${pct}%"></i></div>
          <div class="capLabel">容量 ${vaultItems.length} / 1300</div>
          <div class="dropHint">＋ 拖入以存入仓库</div>
        </div>`;
      }
      const c = s.char!;
      const items = ITEMS.filter((i) => i.ownerId === c.id);
      const eq = items.filter((i) => i.equipped);
      const power = eq.length ? Math.round(eq.reduce((a, i) => a + i.power, 0) / eq.length) : c.power;
      const nDupe = items.filter((i) => dupes.has(i.id)).length;
      return `<div class="storeHead ${FILTER.owner === c.id ? 'focused' : ''}" data-drop="char" data-char="${esc(c.id)}"
        data-act="head-focus" data-col="${esc(c.id)}" title="${esc(c.name)} · Lv.${c.level}">
        ${c.background ? `<div class="shade" style="background-image:url('${esc(c.background)}');background-size:cover;background-position:center;opacity:.65"></div>` : '<div class="shade"></div>'}
        <div class="inner">
          ${c.emblem ? `<img class="emblem" src="${esc(c.emblem)}" alt="" />` : '<div class="emblem vaultIcon">◆</div>'}
          <div class="meta"><b>${esc(c.className)}</b><small>${items.length} 件${nDupe ? ` · ${nDupe} 重复` : ''}</small></div>
          <div class="power">${power || ''}</div>
        </div>
        <div class="dropHint">＋ 拖入以转移到 ${esc(c.className)}</div>
      </div>`;
    })
    .join('');
  $('dimHeader').innerHTML = `<div class="gutter">部位</div>${headHtml}`;
}

/** DIM 风格搜索语法：is:dupe / is:best / is:locked / is:unlocked / is:equipped / tag:favorite / not:xxx */
function parseQuery(raw: string): { text: string; flags: Set<string>; tags: Set<string>; not: Set<string> } {
  const flags = new Set<string>();
  const tags = new Set<string>();
  const not = new Set<string>();
  const words: string[] = [];
  for (const tok of raw.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    if (tok.startsWith('is:')) flags.add(tok.slice(3));
    else if (tok.startsWith('tag:')) tags.add(tok.slice(4));
    else if (tok.startsWith('not:')) not.add(tok.slice(4));
    else words.push(tok);
  }
  return { text: words.join(' '), flags, tags, not };
}

function filterItems(dupes: Set<string>, best: Set<string>): D2Item[] {
  const pq = parseQuery(FILTER.q);
  const result = ITEMS.filter((i) => {
    if (FILTER.owner !== 'all' && FILTER.owner !== 'vault' && i.ownerId !== FILTER.owner && i.ownerId !== 'vault') return false;
    if (FILTER.owner === 'vault' && i.ownerId !== 'vault') return false;
    if (FILTER.kind !== 'all' && i.kind !== FILTER.kind) return false;
    if (FILTER.onlyDupe || pq.flags.has('dupe')) {
      if (!dupes.has(i.id)) return false;
    }
    if (FILTER.onlyBest || pq.flags.has('best')) {
      if (!best.has(i.id)) return false;
    }
    if (FILTER.onlyUnlocked || pq.flags.has('unlocked') || pq.not.has('locked')) {
      if (i.locked) return false;
    }
    if (pq.flags.has('locked') && !i.locked) return false;
    if (pq.flags.has('equipped') && !i.equipped) return false;
    const tag = (TAGS[i.id] || '').toLowerCase();
    if (pq.tags.size && !pq.tags.has(tag)) return false;
    if (pq.not.has('dupe') && dupes.has(i.id)) return false;
    if (pq.not.has('equipped') && i.equipped) return false;
    if (pq.text) {
      const hay = `${i.name} ${i.category} ${i.selectedPerks.join(' ')} ${tag} ${i.owner}`.toLowerCase();
      if (!pq.text.split(/\s+/).every((w) => hay.includes(w))) return false;
    }
    return true;
  });
  result.sort((a, b) => b.power - a.power || a.name.localeCompare(b.name));
  return result;
}

function tile(i: D2Item, dupes: Set<string>, best: Set<string>, equipped = false): string {
  const isDupe = dupes.has(i.id);
  const isBest = best.has(i.id);
  const cls = ['tile', `rarity-${Math.min(i.rarity, 7)}`, isDupe ? 'dupe' : '', isBest ? 'best' : '',
    equipped ? 'equipped' : '', DETAIL_ID === i.id ? 'selected' : ''].join(' ');
  const tip = `${i.name}\n${i.power ? `装等 ${i.power} · ` : ''}${i.rarityName} · ${i.category} · ${i.owner}${i.locked ? ' · 🔒' : ''}\n${i.selectedPerks.slice(0, 4).join(' | ')}`;
  return `<div class="${cls}" data-act="item" data-id="${esc(i.id)}" data-drag-id="${esc(i.id)}"
    draggable="true" title="${esc(tip)}">
    <img class="icon" src="${esc(i.icon)}" loading="lazy" alt="" draggable="false" />
    ${i.locked ? '<span class="lockDot">🔒</span>' : ''}
    ${isBest || isDupe ? '<span class="mark"></span>' : ''}
    ${i.power ? `<span class="tpower">${i.power}</span>` : ''}
  </div>`;
}

function renderInventory(dupes: Set<string>, best: Set<string>): void {
  const filtered = filterItems(dupes, best);
  $('searchCount').textContent = `${filtered.length} / ${ITEMS.length} 件`;
  const storeList = stores();
  const byStoreBucket = new Map<string, D2Item[]>();
  for (const it of filtered) {
    const k = `${it.ownerId}|${it.bucketHash || it.category}`;
    if (!byStoreBucket.has(k)) byStoreBucket.set(k, []);
    byStoreBucket.get(k)!.push(it);
  }
  const allBuckets = [...new Set(filtered.map((i) => (i.bucketHash ? String(i.bucketHash) : i.category)))].sort(bucketSort);

  const html = CATEGORIES.map((cat) => {
    const catBuckets = allBuckets.filter((b) =>
      cat.key === 'other'
        ? !CATEGORIES.slice(0, 3).some((c) => c.buckets.includes(Number(b)))
        : cat.buckets.includes(Number(b)),
    );
    if (!catBuckets.length) return '';
    const catCollapsed = COLLAPSED_CATS.has(cat.key);
    // DIM 把「已装备」单独放在武器/护甲类别顶部，角色各装备槽横排，与仓库列同排对齐
    const equippedRow = !catCollapsed && (cat.key === 'weapons' || cat.key === 'armor')
      ? `<div class="store-row" data-row-equip="${cat.key}">
          <div class="bucketLabel"><b>已装备</b><small>EQUIPPED</small></div>
          ${storeList.map((s) => {
            if (s.key === 'vault') return '<div class="store-cell empty"></div>';
            const eq = filtered.filter((i) =>
              i.ownerId === s.key && i.equipped && cat.buckets.includes(i.bucketHash));
            return `<div class="store-cell ${eq.length ? '' : 'empty'}" data-drop="char" data-char="${esc(s.key)}">
              <div class="equip-strip">${eq.map((i) => `
                <div class="equip-slot" data-drop="equip" data-char="${esc(s.key)}"
                  data-bucket="${esc(String(i.bucketHash))}"
                  title="${esc(`${i.name}（${i.power}）· 拖出可转移，拖入可替换`)}">
                  ${tile(i, dupes, best, true)}
                </div>`).join('')}</div>
            </div>`;
          }).join('')}
        </div>`
      : '';
    const rows = catCollapsed ? '' : catBuckets.map((bk) => {
      const rowCollapsed = COLLAPSED.has(bk);
      const label = filtered.find((i) => (i.bucketHash ? String(i.bucketHash) : i.category) === bk)?.category || bk;
      const cellHtml = storeList.map((s) => {
        const arr = byStoreBucket.get(`${s.key}|${bk}`) || [];
        const isVault = s.key === 'vault';
        const bag = arr.filter((i) => !i.equipped);
        const dropAttr = isVault ? 'data-drop="vault"' : `data-drop="char" data-char="${esc(s.key)}"`;
        return `<div class="store-cell ${bag.length ? '' : 'empty'}" ${dropAttr} data-char="${esc(s.key)}">
          ${rowCollapsed ? '' : `<div class="sub-bucket">${bag.map((i) => tile(i, dupes, best)).join('')}</div>`}
        </div>`;
      }).join('');
      return `<div class="store-row" data-row-bucket="${esc(bk)}">
        <div class="bucketLabel" data-act="toggle-bucket" data-bucket="${esc(bk)}" title="点击折叠/展开该部位">
          <b>${esc(label)}</b><small>${rowCollapsed ? '▸' : '▾'}</small>
        </div>
        ${cellHtml}
      </div>`;
    }).join('');
    return `<div class="catBar" data-act="toggle-cat" data-cat="${esc(cat.key)}">
      <b>${esc(cat.label)}</b><small>${esc(cat.en)}</small>
      <span class="tiny">${catBuckets.length} 个部位</span>
      <span class="toggle">${catCollapsed ? '▸' : '▾'}</span>
    </div>${equippedRow}${rows}`;
  }).join('');

  $('tabContent').innerHTML = html || '<div class="note" style="margin:16px">没有匹配的道具，试试清空搜索或关闭筛选。</div>';
}

function renderDupes(): void {
  $('searchCount').textContent = `${GROUPS.length} 组重复`;
  $('tabContent').innerHTML = `
    <div class="toolbar">
      <label class="check"><input type="checkbox" data-o="exact" ${OPTS.mode === 'exact' ? 'checked' : ''} />完全重复模式（含 Perk / 属性）</label>
      <label class="check"><input type="checkbox" data-o="ownerScope" ${OPTS.ownerScope === 'same' ? 'checked' : ''} />仅同位置内比对</label>
      <span class="tiny">${OPTS.mode === 'exact' ? '关闭后改为「同名提示」，同名称即归为一组' : '当前为同名提示，可能包含不同 Roll'}</span>
    </div>
    <div class="warnBox">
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
  $('searchCount').textContent = `${selected} 项待执行`;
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
    <div class="warnBox">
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
  const width = 448;
  const height = 560;
  if (ev && typeof ev.clientX === 'number' && window.innerWidth > 700) {
    let x = ev.clientX + 16;
    if (x + width > window.innerWidth - 8) x = ev.clientX - width - 16;
    let y = ev.clientY + 12;
    if (y + height > window.innerHeight - 8) y = window.innerHeight - Math.min(height, window.innerHeight - 16) - 8;
    DETAIL_POS = { x: Math.max(8, x), y: Math.max(58, y) };
  } else {
    DETAIL_POS = { x: Math.max(8, window.innerWidth - width - 12), y: 60 };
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
  const isBest = group?.best.id === it.id;
  el.className = `detail rarity-${Math.min(it.rarity, 7)}`;
  el.style.left = DETAIL_POS.x + 'px';
  el.style.top = DETAIL_POS.y + 'px';
  el.style.maxHeight = Math.max(220, window.innerHeight - DETAIL_POS.y - 12) + 'px';

  const sidecar = `<div class="dSide">
    <div class="sLbl">移动 / 装备</div>
    ${it.transferable ? `
      ${it.ownerId !== 'vault' ? `<button class="sBtn" data-act="quick-move" data-target="vault">存入仓库</button>` : ''}
      ${CHARACTERS.map((c) => `
        ${canEquipOn(it, c) ? `<button class="sBtn primary" data-act="quick-equip" data-char="${esc(c.id)}">装备到 ${esc(c.className)}</button>` : ''}
        ${it.ownerId !== c.id ? `<button class="sBtn" data-act="quick-move" data-target="${esc(c.id)}">转移到 ${esc(c.className)}</button>` : ''}
      `).join('')}
    ` : '<div class="tiny" style="padding:4px">不可转移</div>'}
    <div class="sLbl">锁定 / 标签</div>
    <button class="sBtn ${it.locked ? 'on' : ''}" data-act="toggle-lock">${it.locked ? '🔓 已锁定' : '🔒 锁定'}</button>
    <button class="sBtn ${tag === 'favorite' ? 'on' : ''}" data-act="quick-tag" data-tag="favorite">★ 收藏</button>
    <button class="sBtn ${tag === 'keep' ? 'on' : ''}" data-act="quick-tag" data-tag="keep">✓ 保留</button>
    <button class="sBtn ${tag === 'junk' ? 'on' : ''}" data-act="quick-tag" data-tag="junk">✕ 冗余</button>
    <div class="sLbl">说明</div>
    <div class="tiny" style="padding:2px 4px">仅锁定/转移/装备，无法分解道具。</div>
  </div>`;

  el.innerHTML = `<div class="dMain">
    <div class="dHead">
      <button class="dClose" data-act="close" title="关闭">✕</button>
      <div class="dName">${esc(it.name)}</div>
      <div class="dSub">${esc(it.rarityName)} · ${esc(it.category)}${it.className !== '通用' ? ` · ${esc(it.className)}` : ''}</div>
      <div class="dBadges">
        ${it.power ? `<span>装等 ${it.power}</span>` : ''}
        <span>${esc(it.owner)}</span>
        ${tier ? `<span class="tier">Starside ${esc(tier)}</span>` : ''}
        ${isBest ? '<span class="best">★ 最优</span>' : group ? '<span class="dup">重复件</span>' : ''}
        ${it.equipped ? '<span>已装备</span>' : ''}${it.inLoadout ? '<span>配装中</span>' : ''}
        ${it.masterwork ? '<span>精铸</span>' : ''}${it.crafted ? '<span>可塑形</span>' : ''}
      </div>
    </div>
    ${it.perkSlots.length ? `<div class="dSockets">${it.perkSlots.map((p) =>
      `<div class="dSocket" title="${esc(p.category)}：${esc(p.selected)}">
        ${p.plugIcon ? `<img src="https://www.bungie.net${esc(p.plugIcon)}" loading="lazy" alt="" />` : ''}
        <small>${esc(p.category)}</small>
      </div>`).join('')}</div>` : ''}
    ${it.perkSlots.length ? `<div class="dSec"><h4>特性 / 插槽</h4>
      ${it.perkSlots.map((p) => `<div class="perkRow">
        ${p.plugIcon ? `<img src="https://www.bungie.net${esc(p.plugIcon)}" loading="lazy" alt="" />` : ''}
        <small>${esc(p.category)}</small><b>${esc(p.selected)}</b>
      </div>`).join('')}
    </div>` : ''}
    ${sm ? (() => {
      const names = ['枪管', '弹匣', 'Perk 1', 'Perk 2'];
      return `<div class="dSec"><h4>Starside PvE 评级 <span>${esc(sm.grade)} · 命中 ${sm.hits}/4</span></h4>
        ${sm.rec.slots.slice(0, 4).map((opts, idx) =>
          `<div class="dRecRow ${sm.detail[idx] ? 'hit' : ''}"><span>${names[idx] || `槽位 ${idx + 1}`}${sm.detail[idx] ? ' ✓' : ''}</span><span>${esc((opts || []).join(' / ') || '不限')}</span></div>`
        ).join('')}
        <div class="tiny" style="margin-top:4px">来自 <a href="https://starside.work/" target="_blank" rel="noopener">Starside</a>（CC BY-NC-SA 4.0）</div>
      </div>`;
    })() : ''}
    ${stats.length ? `<div class="dSec"><h4>属性</h4>
      ${stats.map(([h, v]) => `<div class="dStat"><span>${esc(mf.statName(h))}</span>
        <div class="dBar"><i style="width:${Math.min(100, Math.round((v / maxStat) * 100))}%"></i></div><b>${v}</b></div>`).join('')}
    </div>` : ''}
    ${group ? `<div class="dSec"><h4>重复组 · ${group.items.length} 件</h4>
      <div class="tiny" style="margin-bottom:6px">${isBest ? '★ 此件为本组推荐保留的最优装备' : `本组推荐保留：${esc(group.best.name)}（${group.best.power} · ${esc(group.best.owner)}）`}</div>
      <div class="dGroupItems">${group.items.map((g) =>
        `<button class="btn sm ${g.id === it.id ? 'primary' : ''}" data-act="item" data-id="${esc(g.id)}">${g.id === group.best.id ? '★ ' : ''}${esc(g.name)} · ${g.power}</button>`
      ).join('')}</div>
    </div>` : ''}
    ${isProtected(it, TAGS, OPTS.protectTagged) ? `<div class="dSec"><div class="tiny">此件属于受保护范围，自动清理不会解锁它。</div></div>` : ''}
  </div>${sidecar}`;
}

/* ---------- 拖拽与移动 ---------- */
function canEquipOn(it: D2Item, c: CharacterInfo): boolean {
  return it.equippable && it.transferable && (it.classType === 3 || it.classType === c.classType);
}

function canDropTo(el: HTMLElement, it: D2Item): boolean {
  const drop = el.dataset.drop;
  if (!drop || !it.transferable) return false;
  if (drop === 'vault') return it.ownerId !== 'vault';
  const c = charById(el.dataset.char || '');
  if (!c) return false;
  if (drop === 'equip') {
    const bk = el.dataset.bucket;
    if (bk && bk !== String(it.bucketHash) && bk !== it.category) return false;
    if (!canEquipOn(it, c)) return false;
    return !(it.ownerId === c.id && it.equipped);
  }
  if (drop === 'char') return it.ownerId !== c.id;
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

/** 按鼠标 X 坐标定位所属栏位（角色或仓库），让整条栏位都是有效拖放区 */
function columnAtX(x: number): { key: string; anchor: HTMLElement | null } {
  const heads = $('dimHeader').querySelectorAll<HTMLElement>('[data-col]');
  for (const h of heads) {
    const r = h.getBoundingClientRect();
    if (x >= r.left - varColPad() && x <= r.right + varColPad()) {
      return { key: h.dataset.col || '', anchor: h };
    }
  }
  return { key: '', anchor: null };
}

function varColPad(): number {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--col-pad')) || 8;
}

/** 整列联动高亮，拖到该栏位任意位置都能看到完整确认范围 */
function highlightColumn(key: string): void {
  document.querySelectorAll('.dragover').forEach((x) => x.classList.remove('dragover'));
  if (!key) return;
  document.querySelectorAll<HTMLElement>('[data-drop]').forEach((el) => {
    const col = el.dataset.drop === 'vault' ? 'vault' : el.dataset.char;
    if (col === key && el.classList.contains('dropOk')) el.classList.add('dragover');
  });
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
    const it = ITEMS.find((x) => x.id === DRAG_ID);
    if (!it) return;
    // 先识别是否悬停在具体装备槽上（替换装备）
    const slot = (e.target as HTMLElement).closest<HTMLElement>('[data-drop="equip"]');
    if (slot && canDropTo(slot, it)) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      highlightColumn(slot.dataset.char || '');
      slot.classList.add('dragover');
      return;
    }
    // 否则按 X 坐标命中整条角色/仓库栏位
    const { key, anchor } = columnAtX(e.clientX);
    if (!anchor || !canDropTo(anchor, it)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    highlightColumn(key);
  });
  document.addEventListener('drop', (e) => {
    if (!DRAG_ID) return;
    const id = e.dataTransfer?.getData('text/plain') || DRAG_ID;
    const it = ITEMS.find((x) => x.id === id);
    const slot = (e.target as HTMLElement).closest<HTMLElement>('[data-drop="equip"]');
    clearDragVisual();
    if (!it) return;
    if (slot && canDropTo(slot, it)) {
      e.preventDefault();
      void performMove(it, slot.dataset.char!, true);
      return;
    }
    const { key, anchor } = columnAtX(e.clientX);
    if (!anchor || !canDropTo(anchor, it)) return;
    e.preventDefault();
    void performMove(it, key, false);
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
    if (targetCharId === 'vault' || it.ownerId !== targetCharId) {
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
      if (equip) await new Promise((r) => setTimeout(r, 320));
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
function onNavClick(e: Event): void {
  const b = (e.target as HTMLElement).closest<HTMLElement>('[data-nav]');
  if (!b) return;
  TAB = b.dataset.nav as any;
  FILTER.owner = 'all';
  render();
}

function onHeaderClick(e: Event): void {
  const t = (e.target as HTMLElement).closest<HTMLElement>('[data-act="head-focus"]');
  if (!t) return;
  const col = t.dataset.col || 'all';
  FILTER.owner = FILTER.owner === col ? 'all' : col;
  render();
}

function onTabChange(e: Event): void {
  const el = e.target as HTMLInputElement;
  if (el.dataset.o) {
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
  } else if (act === 'toggle-group') {
    const key = target.dataset.key!;
    if (COLLAPSED.has(key)) COLLAPSED.delete(key);
    else COLLAPSED.add(key);
    renderDupes();
  } else if (act === 'toggle-cat') {
    const key = 'cat:' + target.dataset.cat;
    if (COLLAPSED_CATS.has(key)) COLLAPSED_CATS.delete(key);
    else COLLAPSED_CATS.add(key);
    renderInventory(dupeIds(), bestIds());
  } else if (act === 'toggle-bucket') {
    const key = target.dataset.bucket!;
    if (COLLAPSED.has(key)) COLLAPSED.delete(key);
    else COLLAPSED.add(key);
    renderInventory(dupeIds(), bestIds());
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
  } else if (act === 'quick-tag') {
    if (!DETAIL_ID) return;
    const tag = target.dataset.tag as TagValue;
    TAGS = saveTag(DETAIL_ID, TAGS[DETAIL_ID] === tag ? undefined : tag);
    recompute();
    render();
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
  const admin = isAdmin() || !CFG?.apiKey || !CFG?.clientId;
  $('modal').classList.remove('hidden');
  $('modal').innerHTML = `<div class="modalCard">
    <h3>设置${isAdmin() ? ' · 管理员' : ''}</h3>
    <div class="field"><label>人物背包每行显示件数（0 = 自动铺满，1~12 = 固定列数，推荐 3~6）</label>
      <input id="cfgCols" type="number" min="0" max="12" value="${ITEM_COLS}" /></div>
    ${admin ? `
    <div class="note" style="margin-bottom:14px">
      当前 OAuth 回调地址：<code>${esc(CFG?.redirectUri || location.origin + '/LizD2/')}</code><br>
      需与 <a href="https://www.bungie.net/en/Application" target="_blank" rel="noopener">Bungie 应用门户</a> 中注册的 Redirect URL 完全一致（含末尾斜杠）；Client Type 选 Public，Origin Header 填 <code>https://hlz974.github.io</code>。若门户里填的地址与默认不同，可在下方覆盖。
    </div>
    <div class="field"><label>Bungie API Key</label><input id="cfgKey" placeholder="32 位 API Key" value="${esc(CFG?.apiKey || '')}" /></div>
    <div class="field"><label>OAuth Client ID</label><input id="cfgClient" placeholder="数字 Client ID" value="${esc(CFG?.clientId || '')}" /></div>
    <div class="field"><label>OAuth 回调地址（可选，默认与部署地址一致）</label><input id="cfgRedirect" placeholder="https://hlz974.github.io/LizD2/" value="${esc(CFG?.redirectUri || '')}" /></div>
    ` : '<div class="note" style="margin-bottom:14px">凭证与管理信息仅管理员可见（按当前登录的 Bungie 账号识别）。</div>'}
    <div class="note" style="margin-bottom:14px">
      Starside PvE 评级数据：${starsideMeta()
        ? `${Object.keys(starsideMeta()!.items).length} 把武器 · 更新于 ${esc(starsideMeta()!.updated)} · 版本 ${esc(starsideMeta()!.sourceVersion)}`
        : '未加载'}<br>
      来源：<a href="https://starside.work/" target="_blank" rel="noopener">starside.work</a> /
      <a href="https://github.com/20XIJI/destiny2-starside" target="_blank" rel="noopener">20XIJI/destiny2-starside</a>（CC BY-NC-SA 4.0）
    </div>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">
      ${admin ? '<button class="btn sm" id="cfgClear">清除本机覆盖</button>' : ''}
      <button class="btn sm" id="cfgCancel">取消</button>
      <button class="btn primary sm" id="cfgSave">保存</button>
    </div>
  </div>`;
  $('cfgCancel').onclick = () => $('modal').classList.add('hidden');
  const clearBtn = $('cfgClear');
  if (clearBtn) clearBtn.onclick = () => {
    clearLocalConfig();
    $('modal').classList.add('hidden');
    location.reload();
  };
  $('cfgSave').onclick = () => {
    const n = Number(($('cfgCols') as HTMLInputElement).value || 0);
    ITEM_COLS = Number.isInteger(n) && n >= 0 && n <= 12 ? n : 0;
    localStorage.setItem(COLS_KEY, String(ITEM_COLS));
    applyCols();
    const keyEl = $('cfgKey') as HTMLInputElement | null;
    const clientEl = $('cfgClient') as HTMLInputElement | null;
    if (admin && keyEl && clientEl) {
      const key = keyEl.value.trim();
      const client = clientEl.value.trim();
      const redirect = ($('cfgRedirect') as HTMLInputElement).value.trim();
      if (!key || !client) return toast('请填写 API Key 与 Client ID');
      saveLocalConfig(key, client, redirect);
      $('modal').classList.add('hidden');
      location.reload();
    } else {
      $('modal').classList.add('hidden');
      render();
      toast('显示设置已保存');
    }
  };
}

init().catch((e) => {
  console.error(e);
  status('初始化失败', 'err');
  toast(e.message || '初始化失败');
});
