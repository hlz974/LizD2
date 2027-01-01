import { D2Item } from './model';

export interface StarsideRec {
  name: string;
  tier: string;
  slots: string[][];
}

export interface StarsideData {
  updated: string;
  sourceVersion: string;
  source: string;
  license: string;
  items: Record<string, StarsideRec>;
}

export interface StarsideMatch {
  rec: StarsideRec;
  hits: number;
  detail: boolean[];
  grade: 'S' | 'A' | 'B' | 'C';
  label: string;
}

let DATA: StarsideData | null = null;

export async function loadStarside(base: string): Promise<void> {
  try {
    const res = await fetch(base + 'data/starside-shopping.json', { cache: 'no-store' });
    if (res.ok) DATA = (await res.json()) as StarsideData;
  } catch {
    DATA = null;
  }
}

export function starsideMeta(): StarsideData | null {
  return DATA;
}

function samePerk(a: string, b: string): boolean {
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

/** 按 Starside PvE 购物清单匹配武器已选 Perk，参考 DIM-tagger 分档规则 */
export function starsideMatch(item: D2Item): StarsideMatch | null {
  if (!DATA || item.kind !== 'weapon' || item.exotic) return null;
  const rec = DATA.items[String(item.hash)];
  if (!rec) return null;
  const slots = (rec.slots || []).slice(0, 4);
  const pool = item.slotPerks.length ? item.slotPerks : item.selectedPerks;
  const window = pool.slice(0, 8);
  const detail = slots.map((opts) => opts.some((o) => window.some((p) => samePerk(p, o))));
  const hits = detail.filter(Boolean).length;
  const traitBoth = !!detail[2] && !!detail[3];

  let grade: StarsideMatch['grade'] = 'C';
  let label = `命中 ${hits}/4 列`;
  if (hits >= 4) {
    grade = 'S';
    label = '四列全中 · 完美 God Roll';
  } else if (traitBoth && (detail[0] || detail[1])) {
    grade = 'A';
    label = '核心双 Perk + 枪管/弹匣命中';
  } else if (traitBoth) {
    grade = 'B';
    label = '核心双 Perk 命中';
  }
  return { rec, hits, detail, grade, label };
}

export function starsideBonus(item: D2Item): number {
  const m = starsideMatch(item);
  if (!m) return 0;
  return { S: 600, A: 380, B: 180, C: 40 }[m.grade];
}
