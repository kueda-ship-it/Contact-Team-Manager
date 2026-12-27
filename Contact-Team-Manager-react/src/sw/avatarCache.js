// アイコン画像（Supabase Storage の公開画像）を Service Worker で持つ。
// Storage 側の期限は 1 時間で、切れるたびに配信元へ問い合わせが出る。画像は差し替えのたびに
// URL が変わるので、一度取ったものは期限まで問い合わせずに返してよい。
export const AVATAR_CACHE = 'avatars-v1';
export const AVATAR_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const AVATAR_MAX_ENTRIES = 300;
// これより大きい画像は受け取りを途中でやめる。ほかのアプリから縮小していない写真が登録されても、
// ここから配信量が膨らまないようにするための歯止め
export const AVATAR_MAX_BYTES = 1024 * 1024;

const FETCHED_AT = 'x-sw-fetched-at';
const PUBLIC_AVATAR_PATH = /^\/storage\/v1\/object\/public\/(avatars\/|uploads\/avatars\/)/;

export function isAvatarRequest({ url, request }) {
    return request.method === 'GET'
        && url.hostname.endsWith('.supabase.co')
        && PUBLIC_AVATAR_PATH.test(url.pathname);
}

const PLACEHOLDER = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#5b5f6b"/>'
    + '<circle cx="20" cy="15" r="7" fill="#c9ccd4"/><path d="M6 38a14 12 0 0 1 28 0z" fill="#c9ccd4"/></svg>';
const placeholder = () => new Response(PLACEHOLDER, { headers: { 'Content-Type': 'image/svg+xml' } });

async function trim(cache) {
    const keys = await cache.keys();
    await Promise.all(keys.slice(0, Math.max(0, keys.length - AVATAR_MAX_ENTRIES)).map(k => cache.delete(k)));
}

export async function handleAvatarRequest({ request, event }) {
    let cache = null;
    let stale = null;
    try {
        cache = await caches.open(AVATAR_CACHE);
        const hit = await cache.match(request.url);
        if (hit) {
            if (Date.now() - Number(hit.headers.get(FETCHED_AT)) < AVATAR_TTL_MS) return hit;
            stale = hit;
        }
    } catch {
        cache = null;   // プライベートモード等で Cache が使えないときは素通し
    }

    let res;
    try {
        // <img> の要求は no-cors で、そのままだと成否も中身も見えない応答になり
        // 1 枚で数 MB 分の保存枠を食う。公開画像は CORS を許しているので cors で取り直す
        res = await fetch(request.url, { mode: 'cors', credentials: 'omit' });
    } catch {
        return stale || fetch(request);
    }
    if (!res.ok) return stale || placeholder();
    if (Number(res.headers.get('content-length')) > AVATAR_MAX_BYTES) {
        if (res.body) res.body.cancel().catch(() => {});
        return placeholder();
    }

    if (cache) {
        const headers = new Headers(res.headers);
        headers.set(FETCHED_AT, String(Date.now()));
        const copy = new Response(res.clone().body, { status: 200, headers });
        const save = cache.put(request.url, copy).then(() => trim(cache)).catch(() => {});
        if (event && event.waitUntil) event.waitUntil(save);
    }
    return res;
}
