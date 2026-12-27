// 保存済みの大きいアイコン画像を縮小版に差し替える（1 回きりの保守用。アプリには含まれない）。
//
//   npm install --no-save sharp
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/shrink-avatars.mjs                  確認だけ（書き込まない）
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/shrink-avatars.mjs --apply          差し替える
//   SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/shrink-avatars.mjs --rollback FILE  元に戻す
//
// 元の画像は消さず、縮小版を avatars/small/ に置いて profiles / teams の avatar_url を向け直す。
// profiles は他の業務アプリと共用なので、差し替えは全アプリに効く。
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

// ほかの業務アプリの社員カードでも使われるので、一覧の 48px より余裕を持たせる
const SIZE_PX = 320;
const SKIP_UNDER_BYTES = 40 * 1024;
const TABLES = ['profiles', 'teams'];

const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.error('SUPABASE_URL と SUPABASE_SERVICE_ROLE_KEY を環境変数で渡してください');
    process.exit(1);
}
const [mode, rollbackFile] = process.argv.slice(2);
if (mode && !['--apply', '--rollback'].includes(mode) || (mode === '--rollback' && !rollbackFile)) {
    console.error('使い方はこのファイルの先頭を見てください');
    process.exit(1);
}

const base = SUPABASE_URL.replace(/\/$/, '');
const auth = { apikey: SUPABASE_SERVICE_ROLE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` };
const publicPrefix = `${base}/storage/v1/object/public/`;
const smallPrefix = `${publicPrefix}avatars/small/`;
const kb = n => `${(n / 1024).toFixed(0)}KB`;

async function api(path, init = {}) {
    const res = await fetch(base + path, { ...init, headers: { ...auth, ...init.headers }, signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return res.json();
}

// 実行中に本人が画像を変えていたら触らないよう、今の URL が一致する行だけ書き換える。
// data: の画像は長すぎて URL に載らないので、data: のままかどうかだけを見る
async function repoint(table, id, from, to) {
    const cond = from.startsWith('data:') ? 'like.data:*' : `eq.${from}`;
    const rows = await api(`/rest/v1/${table}?${new URLSearchParams({ id: `eq.${id}`, avatar_url: cond, select: 'id' })}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ avatar_url: to }),
    });
    return rows.length === 1;
}

if (mode === '--rollback') {
    for (const { table, id, before, after } of JSON.parse(await readFile(rollbackFile, 'utf8'))) {
        console.log(await repoint(table, id, after, before) ? '戻した' : '対象外（変更済み）', table, id);
    }
    process.exit(0);
}

const targets = [];
for (const table of TABLES) {
    const rows = await api(`/rest/v1/${table}?select=id,avatar_url&avatar_url=not.is.null&order=id&limit=1000`);
    if (rows.length === 1000) throw new Error(`${table} が 1000 行に達したので、分けて読む必要があります`);
    for (const { id, avatar_url: url } of rows) {
        if (url.startsWith(smallPrefix)) continue;
        if (url.startsWith(publicPrefix) || url.startsWith('data:image/')) targets.push({ table, id, url });
    }
}

async function sizeOf(url) {
    if (url.startsWith('data:')) return url.length;
    const res = await fetch(url, { method: 'HEAD' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return Number(res.headers.get('content-length'));
}

async function shrink(url) {
    const { default: sharp } = await import('sharp');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return sharp(Buffer.from(await res.arrayBuffer()))
        .rotate()
        .resize(SIZE_PX, SIZE_PX, { fit: 'outside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toBuffer();
}

const log = [];
const logFile = `shrink-avatars-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
let beforeTotal = 0;
let afterTotal = 0;
let failed = 0;

for (const { table, id, url } of targets) {
    try {
        const size = await sizeOf(url);
        beforeTotal += size;
        if (size < SKIP_UNDER_BYTES) { afterTotal += size; continue; }
        if (mode !== '--apply') { console.log('対象', table, id, kb(size)); continue; }

        const small = await shrink(url);
        if (small.length >= size) { afterTotal += size; continue; }
        const path = `small/${id}-${createHash('sha256').update(small).digest('hex').slice(0, 8)}.webp`;
        await api(`/storage/v1/object/avatars/${path}`, {
            method: 'POST',
            headers: { 'Content-Type': 'image/webp', 'cache-control': 'max-age=31536000', 'x-upsert': 'true' },
            body: small,
        });

        const after = `${publicPrefix}avatars/${path}`;
        log.push({ table, id, before: url, after });
        await writeFile(logFile, JSON.stringify(log, null, 2));   // 書き換える前に戻し方を残す
        const done = await repoint(table, id, url, after);
        afterTotal += done ? small.length : size;
        console.log(done ? '差し替え' : '見送り（変更済み）', table, id, `${kb(size)} → ${kb(small.length)}`);
    } catch (e) {
        failed++;
        console.error('失敗', table, id, e.message);
    }
}

console.log(mode === '--apply'
    ? `合計 ${kb(beforeTotal)} → ${kb(afterTotal)}。${log.length ? `戻すとき: --rollback ${logFile}` : '差し替えはありません'}`
    : `合計 ${kb(beforeTotal)}。書き込みはしていません（--apply で差し替え）`);
if (failed) { console.error(`${failed} 件失敗しました`); process.exit(1); }
