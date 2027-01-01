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
  masterwork: boolean;
  crafted: boolean;
  exotic: boolean;
  quantity: number;
}

const WEAPON_CATEGORY = 1;
const ARMOR_CATEGORY = 2;

export function normalizeProfile(profile: any, manifest: Manifest): D2Item[] {
  const chars: Record<string, any> = profile.characters?.data || {};
  const charIds = Object.keys(chars);
  const charNames: Record<string, string> = {};
  const counts: Record<string, number> = {};
  for (const cid of charIds) {
    const classHash = chars[cid]?.classHash;
    const cls = manifest.def(classHash)?.classType;
    const base = manifest.className(typeof cls === 'number' ? cls : 3);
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
    let masterwork = false;
    let crafted = false;
    for (let i = 0; i < socketsRaw.length; i++) {
      const s = socketsRaw[i];
      const catHash = socketEntries[i]?.socketCategoryHash;
      const isPerkCat = manifest.isPerkCategory(catHash);
      if (!s?.plugHash || !s.isEnabled) {
        if (isPerkCat) slotPerks.push('');
        continue;
      }
      const plugDef = manifest.def(s.plugHash);
      const plugName = manifest.nameOf(plugDef);
      if (isPerkCat && s.isVisible) {
        if (/masterwork|精铸/i.test(plugName)) masterwork = true;
        else if (/^enhanced |强化/i.test(plugName)) crafted = true;
        else if (plugName && !/default|empty|none/i.test(plugName)) {
          selectedPerks.push(plugName);
          slotPerks.push(plugName);
        } else {
          slotPerks.push('');
        }
      } else if (/masterwork|精铸/i.test(plugName) && /masterwork/i.test(manifest.nameOf(manifest.tables.DestinySocketCategoryDefinition?.[String(catHash)]))) {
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

    result.push({
      id,
      hash: it.itemHash,
      name: manifest.nameOf(def) || `#${it.itemHash}`,
      icon: 'https://www.bungie.net' + manifest.iconOf(def),
      rarity,
      rarityName,
      bucketHash: it.bucketHash || def?.inventory?.bucketTypeHash || 0,
      category: manifest.bucketName(it.bucketHash || def?.inventory?.bucketTypeHash || 0),
      kind,
      owner: entry.owner,
      ownerId: entry.ownerId,
      characterId: entry.ownerId === 'vault' ? vaultCharacterId : entry.ownerId,
      equipped: entry.isEquip || !!instance?.isEquipped,
      inLoadout: loadoutIds.has(id),
      locked: it.lockState === 1,
      lockable: !!it.lockable,
      power: instance?.primaryStat?.value || instance?.itemLevel || 0,
      classType: typeof def?.classType === 'number' ? def.classType : 3,
      className: manifest.className(typeof def?.classType === 'number' ? def.classType : 3),
      stats,
      selectedPerks: [...new Set(selectedPerks)].sort(),
      slotPerks,
      masterwork,
      crafted,
      exotic: /exotic|异域/i.test(rarityName) || rarity === 5,
      quantity: it.quantity || 1,
    });
  }
  return result;
}
