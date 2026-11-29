-- 投稿の日付を JST の暦日でそろえた列を足す（Issue #136）
--
-- 投稿は日時（published_at）か日付（published_date）のどちらかを持つ。published_at::date は接続の
-- タイムゾーン（Supabase の既定は UTC）で日付にするので、JST の 0 時〜9 時の投稿が前の日になっていた。
-- 日付で並べる・絞り込むときは、この列を使う。

alter table public.posts
  add column published_on date
  generated always as (coalesce(published_date, (published_at at time zone 'Asia/Tokyo')::date)) stored;

comment on column public.posts.published_on is
  '投稿の日付（JST の暦日）。published_date か、published_at を JST にした日付（Issue #136）';

create index posts_published_on_idx on public.posts (published_on);
