-- 題名の無い投稿（トークなど）を、書いた人と日時で呼ぶ（表示用。保存はしない）
--
-- 投稿の題名（posts.title）は、元の投稿に付いていた題名という事実なので、作った名前は書き込まない。
-- 画面に出すときに、この関数で作る。PostgREST の計算した列（display_title）としても読める。
-- - 題名があれば、その題名
-- - 無ければ「書いた人 日時」。書いた人は投稿の発信者（いちばん先に付いたもの）、無ければ情報源の持ち主、
--   それも無ければ情報源の名前。日時は JST。日付だけの投稿は、日付の精度（年・月・日）に合わせる

create function public.display_title(p public.posts) returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(
    nullif(btrim(p.title), ''),
    nullif(concat_ws(' ',
      coalesce(
        (select e.canonical_name
           from public.links l
           join public.entities e on e.id = l.to_id
          where l.from_type = 'post' and l.from_id = p.id and l.role = 'author'
            and l.to_type = 'entity' and l.review_state = 'accepted'
          order by l.created_at, l.id
          limit 1),
        (select e.canonical_name
           from public.channels ch
           join public.entities e on e.id = ch.owner_entity_id
          where ch.id = p.channel_id),
        (select ch.name from public.channels ch where ch.id = p.channel_id)
      ),
      case
        when p.published_at is not null then
          to_char(p.published_at at time zone 'Asia/Tokyo', 'FMYYYY"年"FMMM"月"FMDD"日" HH24:MI')
        when p.published_date is not null and p.published_date_precision = 'year' then
          to_char(p.published_date, 'FMYYYY"年"')
        when p.published_date is not null and p.published_date_precision = 'month' then
          to_char(p.published_date, 'FMYYYY"年"FMMM"月"')
        when p.published_date is not null then
          to_char(p.published_date, 'FMYYYY"年"FMMM"月"FMDD"日"')
      end
    ), '')
  )
$$;

comment on function public.display_title(public.posts) is
  '投稿の呼び名（表示用）。題名が無ければ「書いた人 日時（JST）」';

revoke all on function public.display_title(public.posts) from public, anon;
grant execute on function public.display_title(public.posts) to authenticated;
