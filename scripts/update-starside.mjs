/**
 * 从 Starside 开源仓库拉取 PvE 购物清单，生成 LizD2 精简评分数据。
 * 运行：npm run update:starside
 * 数据源：https://github.com/20XIJI/destiny2-starside (CC BY-NC-SA 4.0)
 */
import { gunzipSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

const BASE = 'https://raw.githubusercontent.com/20XIJI/destiny2-starside/main/site/assets/rec/';
const FILES = ['shopping-primary.json.gz', 'shopping-special.json.gz', 'shopping-heavy.json.gz', 'shopping-other.json.gz'];
const OUT = new URL('../public/data/starside-shopping.json', import.meta.url);

function extractPerks(text) {
  if (!text) return [];
  return [...text.matchAll(/\{perk\|([^}]+)\}/g)]
    .map((m) => m[1].trim())
    .filter(Boolean);
}

const items = {};
let sourceVersion = '';

for (const file of FILES) {
  const res = await fetch(BASE + file);
  if (!res.ok) throw new Error(`下载失败 ${file}: ${res.status}`);
  const data = JSON.parse(gunzipSync(Buffer.from(await res.arrayBuffer())).toString('utf8'));
  sourceVersion = data.ver || sourceVersion;
  const E = data.e || [];
  for (const page of Object.values(data.pages || {})) {
    for (const sec of page.secs || []) {
      for (const group of sec.groups || []) {
        for (const it of group.items || []) {
          const hash = String(it.key || '').replace(/^item:/, '');
          if (!/^\d+$/.test(hash)) continue;
          const slots = [];
          for (const slot of it.slots || []) {
            const perks = [];
            for (const ei of slot.e || []) {
              const entry = E[ei];
              if (Array.isArray(entry) && typeof entry[2] === 'string') {
                for (const p of extractPerks(entry[2])) {
                  if (!perks.includes(p)) perks.push(p);
                }
              }
            }
            slots.push(perks);
          }
          items[hash] = {
            name: it.id?.nm || '',
            tier: it.rank?.t || it.attrs?.tier?.[0] || '',
            slots: slots.slice(0, 5), // 枪管 / 弹匣 / Perk1 / Perk2 / 起源特性
          };
        }
      }
    }
  }
}

const out = {
  updated: new Date().toISOString().slice(0, 10),
  sourceVersion,
  source: 'https://github.com/20XIJI/destiny2-starside',
  license: 'CC BY-NC-SA 4.0 · Starside',
  items,
};

mkdirSync(new URL('../public/data/', import.meta.url), { recursive: true });
writeFileSync(OUT, JSON.stringify(out), 'utf8');
console.log(`Starside 数据已更新：${Object.keys(items).length} 把武器，版本 ${sourceVersion}`);
