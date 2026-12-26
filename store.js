// データ層: 端末内(IndexedDB)への保存と、GitHub の非公開リポジトリとの同期。
// 同期はレシピ単位で「更新日時が新しい方」を採用する。

const API = 'https://api.github.com';
const DATA_FILE = 'recipes.json';
const CONFIG_KEY = 'cooking-recipes:github';

// ---------- IndexedDB ----------

let dbPromise;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('cooking-recipes', 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('recipes', { keyPath: 'id' });
      req.result.createObjectStore('photos', { keyPath: 'id' }); // { id, blob, uploaded }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function dbRun(store, mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// ---------- レシピ ----------

const str = (v) => (typeof v === 'string' ? v : '');
const list = (v) => (Array.isArray(v) ? v : []);

// 同期やバックアップ復元で入ってくるデータの形をそろえる
function normalize(r) {
  if (!r || typeof r.id !== 'string' || !/^[\w-]+$/.test(r.id)) return null;
  const updatedAt = Number(r.updatedAt) || 0;
  if (r.deleted) return { id: r.id, deleted: true, updatedAt };
  return {
    id: r.id,
    title: str(r.title) || '(無題)',
    servings: str(r.servings),
    time: str(r.time),
    tags: list(r.tags).filter((t) => typeof t === 'string'),
    ingredients: list(r.ingredients)
      .filter(Boolean)
      .map((i) => ({ name: str(i.name), amount: str(i.amount) })),
    steps: list(r.steps).filter((s) => typeof s === 'string'),
    memo: str(r.memo),
    source: str(r.source),
    photo: /^[\w-]+$/.test(str(r.photo)) ? r.photo : '',
    favorite: r.favorite === true,
    cooked: list(r.cooked)
      .filter((c) => c && typeof c.date === 'string')
      .map((c) => ({ date: c.date, note: str(c.note) })),
    createdAt: Number(r.createdAt) || updatedAt,
    updatedAt,
  };
}

const loadAll = () => dbRun('recipes', 'readonly', (s) => s.getAll());

export async function getRecipes() {
  return (await loadAll()).filter((r) => !r.deleted);
}

export async function saveRecipe(recipe) {
  const now = Date.now();
  const saved = normalize({
    ...recipe,
    id: recipe.id || crypto.randomUUID(),
    createdAt: recipe.createdAt || now,
    // 時計がずれた端末の後でも、この編集が必ず新しくなるようにする
    updatedAt: Math.max(now, (recipe.updatedAt || 0) + 1),
  });
  await dbRun('recipes', 'readwrite', (s) => s.put(saved));
  scheduleSync();
  return saved;
}

export async function deleteRecipe(recipe) {
  const updatedAt = Math.max(Date.now(), recipe.updatedAt + 1);
  // 他の端末にも削除を伝えるため、印だけ残す
  await dbRun('recipes', 'readwrite', (s) => s.put({ id: recipe.id, deleted: true, updatedAt }));
  if (recipe.photo) await dbRun('photos', 'readwrite', (s) => s.delete(recipe.photo));
  scheduleSync();
}

// 手元より新しいものだけを1つのトランザクションで取り込む
async function mergeIntoDb(incoming) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('recipes', 'readwrite');
    const store = tx.objectStore('recipes');
    let changed = 0;
    for (const r of incoming) {
      const req = store.get(r.id);
      req.onsuccess = () => {
        if (!req.result || r.updatedAt > req.result.updatedAt) {
          store.put(r);
          changed++;
        }
      };
    }
    tx.oncomplete = () => resolve(changed);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

// ---------- 写真 ----------

export async function addPhoto(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, 1200 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.82));
  if (!blob) throw new Error('写真を変換できませんでした');
  const id = crypto.randomUUID();
  await dbRun('photos', 'readwrite', (s) => s.put({ id, blob, uploaded: false }));
  return id;
}

export async function getPhoto(id) {
  const local = await dbRun('photos', 'readonly', (s) => s.get(id));
  if (local) return local.blob;
  if (!getConfig()) return null;
  const res = await gh(repoPath(`/contents/photos/${id}.jpg`), {
    accept: 'application/vnd.github.raw+json',
  });
  if (!res.ok) return null;
  const blob = new Blob([await res.arrayBuffer()], { type: 'image/jpeg' });
  await dbRun('photos', 'readwrite', (s) => s.put({ id, blob, uploaded: true }));
  return blob;
}

// ---------- GitHub ----------

export function getConfig() {
  try {
    return JSON.parse(localStorage.getItem(CONFIG_KEY));
  } catch {
    return null;
  }
}

const repoPath = (path, config = getConfig()) => `/repos/${config.repo}${path}`;

function gh(path, { method = 'GET', body, accept, token } = {}) {
  return fetch(API + path, {
    method,
    cache: 'no-store',
    headers: {
      Accept: accept || 'application/vnd.github+json',
      Authorization: `Bearer ${token || getConfig()?.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
    body: body && JSON.stringify(body),
  });
}

async function ghError(res) {
  const { message = '' } = await res.json().catch(() => ({}));
  if (res.status === 401) return new Error('トークンが無効か、期限切れです');
  if (res.status === 403 && !/rate limit/i.test(message))
    return new Error('トークンに Contents の書き込み権限がありません');
  if (res.status === 404) return new Error('リポジトリが見つからないか、トークンに権限がありません');
  return new Error(`GitHub エラー ${res.status}: ${message}`);
}

export async function connect(repo, token) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('「ユーザー名/リポジトリ名」の形で入力してください');
  const res = await gh(repoPath('', { repo }), { token });
  if (!res.ok) throw await ghError(res);
  if (!(await res.json()).private)
    throw new Error('このリポジトリは公開されています。Private のリポジトリを指定してください');
  // 接続先が変わった場合に備え、手元の写真はすべて送り直しの対象にする
  const photos = await dbRun('photos', 'readonly', (s) => s.getAll());
  for (const p of photos) await dbRun('photos', 'readwrite', (s) => s.put({ ...p, uploaded: false }));
  localStorage.setItem(CONFIG_KEY, JSON.stringify({ repo, token }));
}

export function disconnect() {
  localStorage.removeItem(CONFIG_KEY);
  clearTimeout(timer);
  report('off');
}

async function toBase64(blob) {
  const url = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
  return url.slice(url.indexOf(',') + 1);
}

const fromBase64 = (b64) => Uint8Array.from(atob(b64.replace(/\s/g, '')), (c) => c.charCodeAt(0));

async function pull() {
  const res = await gh(repoPath(`/contents/${DATA_FILE}`));
  if (res.status === 404) return { sha: undefined, recipes: [] }; // 初回
  if (!res.ok) throw await ghError(res);
  let file = await res.json();
  const { sha } = file;
  if (file.encoding !== 'base64') {
    // 1MB を超えると本文が省略されるので blob API で取り直す
    const blobRes = await gh(repoPath(`/git/blobs/${sha}`));
    if (!blobRes.ok) throw await ghError(blobRes);
    file = await blobRes.json();
  }
  const data = JSON.parse(new TextDecoder().decode(fromBase64(file.content)));
  if (!Array.isArray(data.recipes)) throw new Error(`${DATA_FILE} の形式が正しくありません`);
  return { sha, recipes: data.recipes.map(normalize).filter(Boolean) };
}

async function pushPhotos() {
  const used = new Set((await getRecipes()).map((r) => r.photo));
  const photos = await dbRun('photos', 'readonly', (s) => s.getAll());
  for (const p of photos) {
    if (p.uploaded || !used.has(p.id)) continue;
    const res = await gh(repoPath(`/contents/photos/${p.id}.jpg`), {
      method: 'PUT',
      body: { message: 'Add photo', content: await toBase64(p.blob) },
    });
    // 写真は上書きしないので、sha を求められたら「もう置いてある」という意味
    const exists = res.status === 422 && /sha/i.test(await res.clone().text());
    if (!res.ok && !exists) throw await ghError(res);
    await dbRun('photos', 'readwrite', (s) => s.put({ ...p, uploaded: true }));
  }
}

async function syncOnce() {
  let changed = 0;
  for (let attempt = 0; ; attempt++) {
    const remote = await pull();
    changed += await mergeIntoDb(remote.recipes);
    await pushPhotos();

    const local = await loadAll();
    const remoteTimes = new Map(remote.recipes.map((r) => [r.id, r.updatedAt]));
    if (local.every((r) => remoteTimes.get(r.id) === r.updatedAt)) return changed;

    local.sort((a, b) => (a.id < b.id ? -1 : 1));
    const json = JSON.stringify({ version: 1, recipes: local }, null, 1);
    const res = await gh(repoPath(`/contents/${DATA_FILE}`), {
      method: 'PUT',
      body: { message: 'Update recipes', content: await toBase64(new Blob([json])), sha: remote.sha },
    });
    if (res.ok) return changed;
    // 他の端末と同時に保存した場合は、取り込み直してもう一度
    if ((res.status === 409 || res.status === 422) && attempt < 3) continue;
    throw await ghError(res);
  }
}

// ---------- 同期の実行管理 ----------

let onStatus = () => {};
export let syncStatus = { state: 'off', message: '' };
function report(state, message = '', changed = 0) {
  syncStatus = { state, message };
  onStatus(syncStatus, changed);
}
export function onSync(fn) {
  onStatus = fn;
}

let timer;
let running = null;
let again = false;

export function scheduleSync() {
  if (!getConfig()) return;
  clearTimeout(timer);
  timer = setTimeout(sync, 1500);
}

export function sync() {
  if (!getConfig()) return Promise.resolve();
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    report('busy');
    try {
      let changed = 0;
      do {
        again = false;
        changed += await syncOnce();
      } while (again);
      if (getConfig()) report('ok', '', changed);
    } catch (e) {
      if (!getConfig()) return;
      const offline = !navigator.onLine || e instanceof TypeError;
      report(offline ? 'offline' : 'error', offline ? '' : e.message);
    } finally {
      running = null;
    }
  })();
  return running;
}

// ---------- バックアップ ----------

export async function exportBackup() {
  const recipes = await getRecipes();
  const photos = {};
  let missing = 0;
  for (const { photo } of recipes) {
    if (!photo) continue;
    const blob = await getPhoto(photo).catch(() => null);
    if (blob) photos[photo] = await toBase64(blob);
    else missing++;
  }
  const blob = new Blob([JSON.stringify({ version: 1, recipes, photos })], { type: 'application/json' });
  return { blob, missing };
}

export async function importBackup(file) {
  let data;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error('ファイルを読み込めませんでした');
  }
  if (!Array.isArray(data?.recipes)) throw new Error('レシピのバックアップではないようです');
  const recipes = data.recipes.map(normalize).filter(Boolean);
  // 削除済みのレシピも復元できるよう、手元が削除済みなら新しい更新として扱う
  const deleted = new Map((await loadAll()).filter((r) => r.deleted).map((r) => [r.id, r.updatedAt]));
  for (const r of recipes)
    if (deleted.has(r.id)) r.updatedAt = Math.max(Date.now(), deleted.get(r.id) + 1);
  for (const [id, b64] of Object.entries(data.photos || {})) {
    if (!/^[\w-]+$/.test(id)) continue;
    const blob = new Blob([fromBase64(b64)], { type: 'image/jpeg' });
    await dbRun('photos', 'readwrite', (s) => s.put({ id, blob, uploaded: false }));
  }
  const changed = await mergeIntoDb(recipes);
  scheduleSync();
  return changed;
}
