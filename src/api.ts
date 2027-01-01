const BUNGIE = 'https://www.bungie.net';
const TOKEN_URL = BUNGIE + '/platform/app/oauth/token/';
const TOKEN_KEY = 'lizd2_token';
const STATE_KEY = 'lizd2_oauth_state';

export interface Token {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  membershipId: string;
}

export interface DestinyAccount {
  membershipType: number;
  destinyMembershipId: string;
  displayName: string;
}

export interface BungieResponse<T = any> {
  ErrorCode: number;
  ErrorStatus: string;
  Message: string;
  Response: T;
}

export function getStoredToken(): Token | null {
  try {
    const raw = localStorage.getItem(TOKEN_KEY);
    return raw ? (JSON.parse(raw) as Token) : null;
  } catch {
    return null;
  }
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

function saveToken(data: {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  membership_id: string;
}): Token {
  const old = getStoredToken();
  const token: Token = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || old?.refreshToken || '',
    expiresAt: Date.now() + data.expires_in * 1000,
    membershipId: data.membership_id || old?.membershipId || '',
  };
  localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
  return token;
}

export function startOAuth(clientId: string, redirectUri: string): void {
  const state = crypto.randomUUID();
  sessionStorage.setItem(STATE_KEY, state);
  const url = new URL(BUNGIE + '/en/oauth/authorize');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('state', state);
  // Bungie 要求 redirect_uri 与门户注册值精确匹配
  url.searchParams.set('redirect_uri', redirectUri);
  location.href = url.toString();
}

export async function handleOAuthCallback(clientId: string): Promise<Token | null> {
  const params = new URLSearchParams(location.search);
  const code = params.get('code');
  const state = params.get('state');
  if (!code) return null;
  const expected = sessionStorage.getItem(STATE_KEY);
  if (!expected || state !== expected) {
    throw new Error('OAuth state 校验失败，请重新登录');
  }
  sessionStorage.removeItem(STATE_KEY);
  history.replaceState(null, '', location.pathname);

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
  });
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  } catch {
    throw new Error(
      '无法连接 Bungie 令牌接口（跨域被拒）：请在 Bungie 应用门户把 Origin Header 设为 https://hlz974.github.io（不带末尾斜杠），保存后等几分钟再试',
    );
  }
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.error_description || data.error || `换取令牌失败 (${res.status})`);
  }
  return saveToken(data);
}

export async function ensureToken(clientId: string): Promise<Token> {
  const token = getStoredToken();
  if (!token) throw new Error('未登录');
  if (Date.now() < token.expiresAt - 60_000) return token;
  if (!token.refreshToken) throw new Error('登录已过期，请重新登录');

  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: token.refreshToken,
    client_id: clientId,
  });
  let res: Response;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
  } catch {
    throw new Error('刷新令牌时无法连接 Bungie（跨域被拒），请检查 Origin Header 配置');
  }
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    clearToken();
    throw new Error('刷新令牌失败，请重新登录');
  }
  return saveToken(data);
}

export async function bungieGet<T = any>(
  path: string,
  apiKey: string,
  token?: string,
): Promise<BungieResponse<T>> {
  const headers: Record<string, string> = { 'X-API-Key': apiKey };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(BUNGIE + path, { headers });
  const json = (await res.json()) as BungieResponse<T>;
  if (json.ErrorCode !== 1) {
    throw new Error(`${json.ErrorStatus}: ${json.Message}`);
  }
  return json;
}

export class BungieApiError extends Error {
  code: number;
  status: string;
  constructor(code: number, status: string, message: string) {
    super(`${status}: ${message}`);
    this.code = code;
    this.status = status;
  }
}

export async function bungiePost<T = any>(
  path: string,
  body: Record<string, unknown>,
  apiKey: string,
  token: string,
): Promise<BungieResponse<T>> {
  const res = await fetch(BUNGIE + path, {
    method: 'POST',
    headers: {
      'X-API-Key': apiKey,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  let json: BungieResponse<T>;
  try {
    json = (await res.json()) as BungieResponse<T>;
  } catch {
    throw new Error(`Bungie 返回异常 (HTTP ${res.status})`);
  }
  if (json.ErrorCode !== 1) {
    throw new BungieApiError(json.ErrorCode, json.ErrorStatus || 'Error', json.Message || '');
  }
  return json;
}

/** Bungie 要求每次写操作间隔至少 0.1s，这里串行排队并留足余量 */
let actionQueue: Promise<unknown> = Promise.resolve();
export function serializeAction<T>(fn: () => Promise<T>): Promise<T> {
  const next = actionQueue.then(async () => {
    const r = await fn();
    await new Promise((resolve) => setTimeout(resolve, 220));
    return r;
  });
  actionQueue = next.catch(() => {});
  return next;
}

export async function getDestinyAccounts(
  membershipId: string,
  apiKey: string,
  token: string,
): Promise<DestinyAccount[]> {
  const r = await bungieGet(`/Platform/User/GetMembershipsById/${membershipId}/-1/`, apiKey, token);
  const data = r.Response;
  const memberships: any[] = data?.destinyMemberships || [];
  const primary = data?.primaryMembershipId;
  return memberships
    .map((m) => ({
      membershipType: m.membershipType,
      destinyMembershipId: m.membershipId,
      displayName: m.bungieNetName || m.displayName || 'Guardian',
      preferred: m.membershipId === primary,
    }))
    .sort((a: any, b: any) => Number(b.preferred) - Number(a.preferred));
}

const PROFILE_COMPONENTS = [
  100, // Profiles
  102, // ProfileInventories (Vault)
  200, // Characters
  201, // CharacterInventories
  205, // CharacterEquipment
  206, // CharacterLoadouts
  300, // ItemInstances
  301, // ItemObjectives
  304, // ItemStats
  305, // ItemSockets
  307, // ItemCommonData
  308, // ItemPlugStates
  309, // ItemPlugObjectives
  310, // ItemReusablePlugs
].join(',');

export async function fetchProfile(
  account: DestinyAccount,
  apiKey: string,
  token: string,
): Promise<any> {
  const path = `/Platform/Destiny2/${account.membershipType}/Profile/${account.destinyMembershipId}/?components=${PROFILE_COMPONENTS}`;
  const r = await bungieGet(path, apiKey, token);
  return r.Response;
}

export async function setItemLockState(
  account: DestinyAccount,
  characterId: string,
  itemInstanceId: string,
  state: boolean,
  apiKey: string,
  token: string,
): Promise<void> {
  await serializeAction(() =>
    bungiePost(
      '/Platform/Destiny2/Actions/Items/SetLockState/',
      {
        itemId: itemInstanceId,
        characterId,
        membershipType: account.membershipType,
        state,
      },
      apiKey,
      token,
    ),
  );
}

/** 转移道具：仓库→角色、角色→仓库、角色→另一角色 */
export async function transferItem(
  account: DestinyAccount,
  opts: {
    itemId: string;
    itemHash: number;
    quantity: number;
    sourceCharacterId: string;
    targetCharacterId: string | 'vault';
  },
  apiKey: string,
  token: string,
): Promise<void> {
  const toVault = opts.targetCharacterId === 'vault';
  await serializeAction(() =>
    bungiePost(
      '/Platform/Destiny2/Actions/Items/TransferItem/',
      {
        // 目标为仓库时，characterId 传来源角色；目标为角色时，传目标角色
        characterId: toVault ? opts.sourceCharacterId : opts.targetCharacterId,
        membershipType: account.membershipType,
        itemId: opts.itemId,
        itemReferenceHash: opts.itemHash,
        stackSize: Math.max(1, opts.quantity),
        transferToVault: toVault,
      },
      apiKey,
      token,
    ),
  );
}

/** 装备道具（道具必须已在该角色背包内） */
export async function equipItem(
  account: DestinyAccount,
  characterId: string,
  itemInstanceId: string,
  apiKey: string,
  token: string,
): Promise<void> {
  await serializeAction(() =>
    bungiePost(
      '/Platform/Destiny2/Actions/Items/EquipItem/',
      {
        characterId,
        membershipType: account.membershipType,
        itemId: itemInstanceId,
      },
      apiKey,
      token,
    ),
  );
}
