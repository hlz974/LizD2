export interface AppConfig {
  apiKey: string;
  clientId: string;
  redirectUri: string;
}

const LOCAL_KEY = 'lizd2_cfg';

export async function loadConfig(): Promise<AppConfig> {
  const base = import.meta.env.BASE_URL || '/LizD2/';
  const redirectUri = location.origin.replace(/\/$/, '') + base;

  let fileCfg: { apiKey?: string; clientId?: string; redirectUri?: string } = {};
  try {
    const res = await fetch(base + 'config.json', { cache: 'no-store' });
    if (res.ok) fileCfg = await res.json();
  } catch {
    /* config.json 可选 */
  }

  let local: { apiKey?: string; clientId?: string; redirectUri?: string } = {};
  try {
    local = JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}');
  } catch {
    /* ignore */
  }

  return {
    apiKey: local.apiKey || fileCfg.apiKey || '',
    clientId: local.clientId || fileCfg.clientId || '',
    redirectUri: (local.redirectUri || fileCfg.redirectUri || redirectUri).trim(),
  };
}

export function saveLocalConfig(apiKey: string, clientId: string, redirectUri?: string): void {
  const obj: { apiKey: string; clientId: string; redirectUri?: string } = {
    apiKey: apiKey.trim(),
    clientId: clientId.trim(),
  };
  if (redirectUri && redirectUri.trim()) obj.redirectUri = redirectUri.trim();
  localStorage.setItem(LOCAL_KEY, JSON.stringify(obj));
}

export function clearLocalConfig(): void {
  localStorage.removeItem(LOCAL_KEY);
}
