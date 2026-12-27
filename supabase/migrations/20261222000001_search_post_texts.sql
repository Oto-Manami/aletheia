-- 本文などの検索に、書いた人・情報源の種類・期間の絞り込みと、並べ方・続きを付ける（Issue #220）
--
-- search_texts（当てはまる順に上限まで）は残し、絞り込み・並べ方・続きのある search_post_texts を足す。
-- - 呼び出した利用者の権限で動くため、見えない行は結果に出ない（search_texts と同じ）
-- - 書いた人は、投稿から人物への author の紐付け（採用したもの）
-- - 期間は投稿の日付（JST の暦日。posts.published_on）。両端を含む
-- - 並べ方: score（当てはまる順。既定）・newest（投稿の新しい順）・oldest（投稿の古い順）
-- - total は条件に合う全部の件数（続きを読むかを決める）。抜粋は返す行の分だけ作る
-- - 当てはまる度合い（pgroonga_score）は索引で探したときだけ出るので、文字の一致は先に索引で探す
--   （materialized）。絞り込みはその後に当てる

create function public.search_post_texts(
  query text,
  author_id uuid default null,
  channel_kind text default null,
  date_from date default null,
  date_to date default null,
  sort text default 'score',
  max_rows integer default 50,
  skip_rows integer default 0
)
returns table (
  asset_id uuid,
  text_type text,
  score double precision,
  snippet text,
  post_id uuid,
  post_title text,
  channel_name text,
  channel_kind text,
  published_at timestamptz,
  published_date date,
  published_date_precision public.date_precision,
  total bigint
)
language sql stable
security invoker
set search_path = public, extensions
as $$
  with matched as materialized (
    select t.asset_id, t.text_type, t.normalized_content,
      pgroonga_score(t.tableoid, t.ctid) as score
    from public.asset_texts t
    where t.normalized_content &@~ app.normalize_text(search_post_texts.query)
  ),
  filtered as (
    select m.asset_id, m.text_type, m.normalized_content, m.score,
      p.id as post_id,
      case when p.id is not null then public.display_title(p) end as post_title,
      ch.name as channel_name, ch.kind as channel_kind,
      p.published_at, p.published_date, p.published_date_precision,
      row_number() over (order by
        case when search_post_texts.sort = 'newest' then p.published_on end desc nulls last,
        case when search_post_texts.sort = 'newest' then p.published_at end desc nulls last,
        case when search_post_texts.sort = 'oldest' then p.published_on end asc nulls last,
        case when search_post_texts.sort = 'oldest' then p.published_at end asc nulls last,
        m.score desc, p.id, m.asset_id, m.text_type) as rn,
      count(*) over () as total
    from matched m
    join public.assets a on a.id = m.asset_id
    left join public.posts p on p.id = a.post_id
    left join public.channels ch on ch.id = p.channel_id
    where (search_post_texts.author_id is null or exists (
        select 1 from public.links l
        where l.from_type = 'post' and l.from_id = p.id and l.to_type = 'entity'
          and l.to_id = search_post_texts.author_id and l.role = 'author'
          and l.review_state = 'accepted'))
      and (search_post_texts.channel_kind is null or ch.kind = search_post_texts.channel_kind)
      and (search_post_texts.date_from is null or p.published_on >= search_post_texts.date_from)
      and (search_post_texts.date_to is null or p.published_on <= search_post_texts.date_to)
  )
  select f.asset_id, f.text_type, f.score,
    array_to_string(
      pgroonga_snippet_html(f.normalized_content,
        pgroonga_query_extract_keywords(app.normalize_text(search_post_texts.query)), 120),
      ' … ') as snippet,
    f.post_id, f.post_title, f.channel_name, f.channel_kind,
    f.published_at, f.published_date, f.published_date_precision, f.total
  from filtered f
  where f.rn > greatest(search_post_texts.skip_rows, 0)
    and f.rn <= greatest(search_post_texts.skip_rows, 0)
      + least(greatest(search_post_texts.max_rows, 1), 200)
  order by f.rn
$$;

comment on function public.search_post_texts(text, uuid, text, date, date, text, integer, integer) is
  '本文などを探す。書いた人・情報源の種類・期間（JST）で絞り、当てはまる順・投稿の新しい順・古い順に並べ、続きを読める。呼び出した利用者の権限で動く（Issue #220）';

revoke all on function public.search_post_texts(text, uuid, text, date, date, text, integer, integer)
  from public, anon;
grant execute on function public.search_post_texts(text, uuid, text, date, date, text, integer, integer)
  to authenticated;
