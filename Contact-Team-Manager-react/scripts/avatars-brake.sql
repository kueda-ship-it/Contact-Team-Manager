-- 通信量が上限に近づいたときの非常用。アイコン画像を全アプリで一時的に外す（頭文字の表示になる）。
-- 画像ファイルは消さない。Supabase の SQL Editor で、使う側のブロックだけを実行する。
-- 開いている画面には、次に名簿を読み直したとき（コンタクトは最大 10 分後）に効く。

-- ▼ 止める
begin;
create table if not exists public.avatar_brake_backup (
    tbl text not null, id text not null, avatar_url text not null, saved_at timestamptz not null default now(),
    primary key (tbl, id)
);
alter table public.avatar_brake_backup enable row level security;   -- ポリシー無し = アプリからは読めない
insert into public.avatar_brake_backup (tbl, id, avatar_url)
    select 'profiles', id::text, avatar_url from public.profiles where nullif(avatar_url, '') is not null
    union all
    select 'teams', id::text, avatar_url from public.teams where nullif(avatar_url, '') is not null
    on conflict (tbl, id) do update set avatar_url = excluded.avatar_url, saved_at = now();
update public.profiles set avatar_url = null where nullif(avatar_url, '') is not null;
update public.teams set avatar_url = null where nullif(avatar_url, '') is not null;
commit;

-- ▼ 戻す（止めている間に本人が登録し直した画像は上書きしない）
begin;
update public.profiles p set avatar_url = b.avatar_url from public.avatar_brake_backup b
    where b.tbl = 'profiles' and b.id = p.id::text and nullif(p.avatar_url, '') is null;
update public.teams t set avatar_url = b.avatar_url from public.avatar_brake_backup b
    where b.tbl = 'teams' and b.id = t.id::text and nullif(t.avatar_url, '') is null;
drop table public.avatar_brake_backup;
commit;
