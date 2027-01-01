import { D2Item } from './model';
import { starsideBonus, starsideMatch } from './starside';

export type TagValue = 'favorite' | 'keep' | 'archive' | 'junk' | 'infuse';
export type Tags = Record<string, TagValue>;

const TAG_KEY = 'lizd2_tags';

export function loadTags(): Tags {
  try {
    return JSON.parse(localStorage.getItem(TAG_KEY) || '{}');
  } catch {
    return {};
  }
}

export function saveTag(id: string, tag: TagValue | undefined): Tags {
  const tags = loadTags();
  if (tag) tags[id] = tag;
  else delete tags[id];
  localStorage.setItem(TAG_KEY, JSON.stringify(tags));
  return tags;
}

export interface DupeGroup {
  key: string;
  mode: 'exact' | 'loose';
  items: D2Item[];
  best: D2Item;
  scoreOf: (item: D2Item) => number;
}

export interface LockAction {
  item: D2Item;
  state: boolean;
  reason: string;
  groupSize: number;
}

export interface DupeOptions {
  mode: 'exact' | 'loose';
  ownerScope: 'all' | 'same';
  protectTagged: boolean;
  unlockRedundant: boolean;
}

export function defaultOptions(): DupeOptions {
  return {
    mode: 'exact',
    ownerScope: 'all',
    protectTagged: true,
    unlockRedundant: false,
  };
}

/** 与 DIM stripAdept 一致：Adept 版本视为同名武器 */
export function stripAdept(name: string): string {
  return name.replace(/\s*[（(]Adept[）)]\s*$/i, '').trim();
}

export function scoreItem(item: D2Item, tags: Tags): number {
  let s = 0;
  if (item.equipped) s += 500;
  if (item.inLoadout) s += 300;
  const tag = tags[item.id];
  if (tag === 'favorite' || tag === 'keep' || tag === 'archive') s += 400;
  if (item.locked) s += 120;
  if (item.masterwork) s += 80;
  if (item.crafted) s += 60;
  s += item.power * 2;
  s += Object.values(item.stats).reduce((a, b) => a + b, 0) * 3;
  s += starsideBonus(item);
  return s;
}

function statSig(item: D2Item): string {
  return Object.entries(item.stats)
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([h, v]) => `${h}:${v}`)
    .join(',');
}

function keyOf(item: D2Item, mode: 'exact' | 'loose', ownerScope: 'all' | 'same'): string | null {
  if (item.kind !== 'weapon' && item.kind !== 'armor') return null;
  const scope = ownerScope === 'same' ? item.ownerId : '';
  const name = item.kind === 'weapon' ? stripAdept(item.name) : item.name;
  const base = `${item.kind}|${name}|${item.classType}|${item.rarity}|${item.bucketHash}|${scope}`;
  if (mode === 'loose') return base;
  return item.kind === 'weapon'
    ? `${base}|P:${item.selectedPerks.join('+')}`
    : `${base}|S:${statSig(item)}`;
}

export function findDuplicates(items: D2Item[], tags: Tags, opts: DupeOptions): DupeGroup[] {
  const buckets = new Map<string, D2Item[]>();
  for (const it of items) {
    const key = keyOf(it, opts.mode, opts.ownerScope);
    if (!key) continue;
    const arr = buckets.get(key);
    if (arr) arr.push(it);
    else buckets.set(key, [it]);
  }
  const groups: DupeGroup[] = [];
  for (const [key, arr] of buckets) {
    if (arr.length < 2) continue;
    const scoreOf = (i: D2Item) => scoreItem(i, tags);
    arr.sort((a, b) => scoreOf(b) - scoreOf(a) || a.id.localeCompare(b.id));
    groups.push({
      key,
      mode: opts.mode,
      items: arr,
      best: arr[0],
      scoreOf,
    });
  }
  groups.sort((a, b) => b.items.length - a.items.length || a.best.name.localeCompare(b.best.name));
  return groups;
}

export function isProtected(item: D2Item, tags: Tags, protectTagged: boolean): boolean {
  if (item.equipped || item.inLoadout || item.exotic || item.masterwork || item.crafted) return true;
  if (protectTagged && tags[item.id]) return true;
  return false;
}

/** 构建锁定预演计划：默认只锁定每组最优件，不解锁任何已有锁定 */
export function buildLockPlan(groups: DupeGroup[], tags: Tags, opts: DupeOptions): LockAction[] {
  const actions: LockAction[] = [];
  for (const g of groups) {
    const best = g.best;
    if (best.lockable && !best.locked) {
      const sm = starsideMatch(best);
      const rank = sm ? ` · Starside ${sm.grade} 档` : '';
      actions.push({
        item: best,
        state: true,
        reason: `${g.mode === 'exact' ? '完全重复' : '同名'}组最优件（共 ${g.items.length} 件，保留此件${rank}）`,
        groupSize: g.items.length,
      });
    }
    if (opts.unlockRedundant) {
      for (const it of g.items.slice(1)) {
        if (it.lockable && it.locked && !isProtected(it, tags, opts.protectTagged)) {
          actions.push({
            item: it,
            state: false,
            reason: `同组冗余重复件（已保留 ${best.name}）`,
            groupSize: g.items.length,
          });
        }
      }
    }
  }
  return actions;
}
