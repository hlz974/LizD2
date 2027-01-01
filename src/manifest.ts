import { bungieGet } from './api';

const DB_NAME = 'LizD2Manifest';
const DB_VERSION = 1;
const STORE = 'tables';

const TABLES = [
  'DestinyInventoryItemDefinition',
  'DestinyStatDefinition',
  'DestinyInventoryBucketDefinition',
  'DestinyClassDefinition',
  'DestinySocketCategoryDefinition',
] as const;

export type TableName = (typeof TABLES)[number];

export class Manifest {
  version: string;
  tables: Record<string, Record<string, any>>;

  constructor(version: string, tables: Record<string, Record<string, any>>) {
    this.version = version;
    this.tables = tables;
  }

  def(hash: number | string | undefined): any {
    if (!hash) return undefined;
    return this.tables.DestinyInventoryItemDefinition?.[String(hash)];
  }

  nameOf(def: any): string {
    return def?.name || def?.displayProperties?.name || '';
  }

  iconOf(def: any): string {
    return def?.icon || def?.displayProperties?.icon || '';
  }

  itemName(hash: number | string | undefined): string {
    return this.nameOf(this.def(hash)) || String(hash || '');
  }

  statName(hash: number | string): string {
    return this.nameOf(this.tables.DestinyStatDefinition?.[String(hash)]) || String(hash);
  }

  bucketName(hash: number | string): string {
    return this.nameOf(this.tables.DestinyInventoryBucketDefinition?.[String(hash)]) || String(hash);
  }

  className(classType: number): string {
    // DestinyClass: 0 Titan, 1 Hunter, 2 Warlock, 3 Unknown
    const names = ['泰坦', '猎人', '术士', '通用'];
    return names[classType] || '通用';
  }

  /** socketCategoryHash 是否属于已选 Perk / 特性 / 精铸类 */
  isPerkCategory(catHash: number | undefined): boolean {
    if (!catHash) return false;
    const def = this.tables.DestinySocketCategoryDefinition?.[String(catHash)];
    const name = this.nameOf(def);
    return /perk|trait|masterwork|intrinsic|特性|perk/i.test(name);
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function idbGet(db: IDBDatabase, key: string): Promise<any | null> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error);
  });
}

function idbSet(db: IDBDatabase, key: string, value: any): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadManifest(
  apiKey: string,
  onProgress?: (done: number, total: number, label: string) => void,
): Promise<Manifest> {
  const res = await bungieGet('/Platform/Destiny2/Manifest/', apiKey);
  const version: string = res.Response.version;
  const paths = res.Response.jsonWorldComponentContentPaths?.['zh-chs']
    || res.Response.jsonWorldComponentContentPaths?.['zh-cht']
    || res.Response.jsonWorldComponentContentPaths?.['en'];
  if (!paths) throw new Error('Manifest 未返回可用的定义表路径');

  const db = await openDb();
  const tables: Record<string, Record<string, any>> = {};
  let done = 0;
  for (const table of TABLES) {
    const rel = paths[table];
    if (!rel) {
      tables[table] = {};
      done++;
      continue;
    }
    const key = `${version}/${table}`;
    let data = await idbGet(db, key);
    if (!data) {
      onProgress?.(done, TABLES.length, `下载 ${table}…`);
      const r = await fetch('https://www.bungie.net' + rel);
      if (!r.ok) throw new Error(`下载定义表失败: ${table} (${r.status})`);
      data = await r.json();
      await idbSet(db, key, data);
    }
    tables[table] = data;
    done++;
    onProgress?.(done, TABLES.length, table);
  }
  db.close();
  return new Manifest(version, tables);
}
