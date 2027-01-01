import { Manifest } from './manifest';

export interface D2Item {
  id: string;
  hash: number;
  name: string;
  icon: string;
  rarity: number;
  rarityName: string;
  bucketHash: number;
  category: string;
  kind: 'weapon' | 'armor' | 'other';
  owner: string;
  ownerId: string;
  characterId: string;
  equipped: boolean;
  inLoadout: boolean;
  locked: boolean;
  lockable: boolean;
  power: number;
  classType: number;
  className: string;
  stats: Record<number, number>;
  selectedPerks: string[];
  slotPerks: string[];
  perkSlots: Array<{ category: string; selected: string; plugIcon: string }>;
  masterwork: boolean;
  crafted: boolean;
  exotic: boolean;
  quantity: number;
  transferable: boolean;
  equippable: boolean;
  equippingLabel: string;
}

export interface CharacterInfo {
  id: string;
  classType: number;
  className: string;
  name: string;
  level: number;
  power: number;
  emblem: string;
  background: string;
}

/** 中文 Manifest 的 classType 可能是数字，也可能是 Titan/Hunter/Warlock 字符串 */
function resolveClassType(def: any): number {
  const v = def?.classType;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    if (/titan|泰坦/i.test(v)) return 0;
    if (/hunter|猎人/i.test(v)) return 1;
    if (/warlock|术士/i.test(v)) return 2;
  }
  return 3;
}

function classNameOf(classDef: any, manifest: Manifest): string {
  return manifest.nameOf(classDef) || manifest.className(resolveClassType(classDef));
}

/** 道具定义里带 classHash，需到 DestinyClassDefinition 表取职业名 */
function resolveClassName(itemDef: any, manifest: Manifest): string {
  const classDef = manifest.tables.DestinyClassDefinition?.[String(itemDef?.classHash ?? '')];
  return classNameOf(classDef, manifest);
}

export function extractCharacters(profile: any, manifest: Manifest): CharacterInfo[] {
  const chars: Record<string, any> = profile.characters?.data || {};
  const counts: Record<string, number> = {};
  return Object.keys(chars).map((id) => {
    const c = chars[id];
    // character.classHash 本身就是 DestinyClassDefinition 的 hash
    const classDef = manifest.tables.DestinyClassDefinition?.[String(c.classHash)];
    const classType = resolveClassType(classDef);
    const className = classNameOf(classDef, manifest);
    counts[className] = (counts[className] || 0) + 1;
    return {
      id,
      classType,
      className,
      name: `${className} ${counts[className]}`,
      level: c.level || 0,
      power: c.powerLevel || 0,
      emblem: c.emblemPath ? 'https://www.bungie.net' + c.emblemPath : '',
      background: c.emblemBackgroundPath ? 'https://www.bungie.net' + c.emblemBackgroundPath : '',
    };
  });
}

const WEAPON_CATEGORY = 1;
const ARMOR_CATEGORY = 2;

export function normalizeProfile(profile: any, manifest: Manifest): D2Item[] {
  const chars: Record<string, any> = profile.characters?.data || {};
  const charIds = Object.keys(chars);
  const charNames: Record<string, string> = {};
  const counts: Record<string, number> = {};
  for (const cid of charIds) {
    const classDef = manifest.def(chars[cid]?.classHash);
    const base = resolveClassName(classDef, manifest);
    counts[base] = (counts[base] || 0) + 1;
    charNames[cid] = `${base} ${counts[base]}`;
  }
  const vaultCharacterId = charIds[0] || '1';

  const loadoutIds = new Set<string>();
  const loadouts = profile.characterLoadouts?.data || {};
  for (const cid of Object.keys(loadouts)) {
    for (const loadout of loadouts[cid]?.loadouts || []) {
      for (const li of loadout?.items || []) {
        if (li?.itemInstanceId) loadoutIds.add(li.itemInstanceId);
      }
    }
  }
  const equippedIds = new Set<string>();
  const equipData = profile.characterEquipment?.data || {};
  for (const cid of Object.keys(equipData)) {
    for (const it of equipData[cid]?.items || []) {
      if (it?.itemInstanceId) equippedIds.add(it.itemInstanceId);
    }
  }

  const rawEntries: Array<{ item: any; ownerId: string; owner: string; isEquip: boolean }> = [];
  for (const it of profile.profileInventory?.data?.items || []) {
    rawEntries.push({ item: it, ownerId: 'vault', owner: '仓库', isEquip: false });
  }
  const invData = profile.characterInventories?.data || {};
  for (const cid of Object.keys(invData)) {
    for (const it of invData[cid]?.items || []) {
      rawEntries.push({ item: it, ownerId: cid, owner: charNames[cid] || cid, isEquip: false });
    }
  }
  for (const cid of Object.keys(equipData)) {
    for (const it of equipData[cid]?.items || []) {
      rawEntries.push({ item: it, ownerId: cid, owner: charNames[cid] || cid, isEquip: true });
    }
  }

  const result: D2Item[] = [];
  for (const entry of rawEntries) {
    const it = entry.item;
    const id = it?.itemInstanceId;
    if (!id) continue; // 堆叠材料/消耗品无实例 ID，不参与重复判定
    const def = manifest.def(it.itemHash);
    const instance = profile.itemInstances?.data?.[id];
    const statsRaw = profile.itemStats?.data?.[id]?.stats || {};
    const socketsRaw = profile.itemSockets?.data?.[id]?.sockets || [];
    const socketEntries = def?.sockets?.socketEntries || [];

    const stats: Record<number, number> = {};
    for (const [hash, v] of Object.entries(statsRaw)) {
      if (typeof (v as any)?.base === 'number') stats[Number(hash)] = (v as any).base;
    }

    const selectedPerks: string[] = [];
    const slotPerks: string[] = [];
    const perkSlots: D2Item['perkSlots'] = [];
    let masterwork = false;
    let crafted = false;
    for (let i = 0; i < socketsRaw.length; i++) {
      const s = socketsRaw[i];
      const catHash = socketEntries[i]?.socketCategoryHash;
      const catDef = manifest.tables.DestinySocketCategoryDefinition?.[String(catHash)];
      const catName = manifest.nameOf(catDef);
      const isPerkCat = manifest.isPerkCategory(catHash);
      if (!s?.plugHash || !s.isEnabled) {
        if (isPerkCat) slotPerks.push('');
        continue;
      }
      const plugDef = manifest.def(s.plugHash);
      const plugName = manifest.nameOf(plugDef);
      const plugIcon = manifest.iconOf(plugDef);
      if (isPerkCat) {
        if (/masterwork|精铸|masterwork/i.test(plugName + ' ' + catName)) {
          masterwork = true;
          perkSlots.push({ category: catName || '精铸', selected: plugName, plugIcon });
        } else if (/^enhanced |强化/i.test(plugName)) {
          crafted = true;
          perkSlots.push({ category: catName || '特性', selected: plugName, plugIcon });
          selectedPerks.push(plugName);
          slotPerks.push(plugName);
        } else if (plugName && !/default|empty|none|默认|空/i.test(plugName)) {
          selectedPerks.push(plugName);
          slotPerks.push(plugName);
          perkSlots.push({ category: catName || '特性', selected: plugName, plugIcon });
        } else {
          slotPerks.push('');
        }
      } else if (/masterwork|精铸/i.test(plugName + ' ' + catName)) {
        masterwork = true;
      }
    }

    const cats: number[] = def?.itemCategoryHashes || [];
    const kind: D2Item['kind'] = cats.includes(WEAPON_CATEGORY)
      ? 'weapon'
      : cats.includes(ARMOR_CATEGORY)
        ? 'armor'
        : 'other';
    const rarity = def?.inventory?.tierType ?? 0;
    const rarityName = def?.inventory?.tierTypeName || '';
    // DIM 以道具定义的 bucketTypeHash 为唯一分桶依据：仓库与角色同类型武器/护甲必须落在同一桶行
    const bucketHash = def?.inventory?.bucketTypeHash || it.bucketHash || 0;
    const classType = resolveClassType(def);

    result.push({
      id,
      hash: it.itemHash,
      name: manifest.nameOf(def) || `#${it.itemHash}`,
      icon: 'https://www.bungie.net' + manifest.iconOf(def),
      rarity,
      rarityName,
      bucketHash,
      category: manifest.bucketName(bucketHash),
      kind,
      owner: entry.owner,
      ownerId: entry.ownerId,
      characterId: entry.ownerId === 'vault' ? vaultCharacterId : entry.ownerId,
      equipped: entry.isEquip || !!instance?.isEquipped,
      inLoadout: loadoutIds.has(id),
      locked: it.lockState === 1,
      lockable: !!it.lockable,
      power: instance?.primaryStat?.value || instance?.itemLevel || 0,
      classType,
      className: resolveClassName(def, manifest),
      stats,
      selectedPerks: [...new Set(selectedPerks)].sort(),
      slotPerks,
      perkSlots,
      masterwork,
      crafted,
      exotic: /exotic|异域/i.test(rarityName) || rarity === 6,
      quantity: it.quantity || 1,
      transferable: !def?.nonTransferrable && it.transferStatus !== 2,
      equippable: Boolean(def?.equippingBlock || def?.equippable),
      equippingLabel: def?.equippingBlock?.uniqueLabel || '',
    });
  }
  return result;
}
