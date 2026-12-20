-- 復元した後の確かめ（packages/backup/README.md の「復元」）。復元先のデータベースで流す。読むだけで、何も変えない
--
-- SQL のダンプは、変更履歴などのトリガー（外部キーの検査を含む）を止めた状態で流し込む。
-- 外部キーの参照先切れがあっても流し込みでは止まらないので、ここで改めて数える。

-- 1. 外部キーごとの参照先切れ（すべて 0 なら、最後に「参照先切れは 0 本」と出る）
do $$
declare
  r record;
  n bigint;
  bad int := 0;
  checked int := 0;
begin
  for r in
    select c.conname, c.conrelid::regclass as child, c.confrelid::regclass as parent,
           (select string_agg(format('ch.%I', a.attname), ',' order by k.ord)
              from unnest(c.conkey) with ordinality k(attnum, ord)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as child_cols,
           (select string_agg(format('p.%I', a.attname), ',' order by k.ord)
              from unnest(c.confkey) with ordinality k(attnum, ord)
              join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum) as parent_cols,
           (select string_agg(format('ch.%I is not null', a.attname), ' and ' order by k.ord)
              from unnest(c.conkey) with ordinality k(attnum, ord)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) as not_null
    from pg_constraint c
    join pg_namespace ns on ns.oid = c.connamespace
    where c.contype = 'f' and ns.nspname in ('public', 'app')
  loop
    execute format(
      'select count(*) from %s ch where %s and not exists (select 1 from %s p where (%s) = (%s))',
      r.child, r.not_null, r.parent, r.parent_cols, r.child_cols
    ) into n;
    checked := checked + 1;
    if n > 0 then
      bad := bad + 1;
      raise notice '参照先切れ: %（%）% 行', r.conname, r.child, n;
    end if;
  end loop;
  raise notice '外部キー % 本を確かめ、参照先切れは % 本', checked, bad;
end $$;

-- 2. 紐付け（links）の元と行き先が残っているか（どちらも外部キーでは守っていない）。missing がすべて 0 ならよい
select l.from_type || ' → ' || l.to_type as link, count(*) as links,
  count(*) filter (
    where case l.from_type
      when 'post' then not exists (select 1 from public.posts p where p.id = l.from_id)
      when 'asset' then not exists (select 1 from public.assets a where a.id = l.from_id)
      else true end
    or case l.to_type
      when 'entity' then not exists (select 1 from public.entities e where e.id = l.to_id)
      when 'event' then not exists (select 1 from public.events e where e.id = l.to_id)
      when 'event_item' then not exists (select 1 from public.event_items e where e.id = l.to_id)
      when 'term' then not exists (select 1 from public.terms t where t.id = l.to_id)
      else true end
  ) as missing
from public.links l
group by 1
order by 1;

-- 3. 止まったままのトリガー（0 ならよい）
select count(*) as disabled_triggers
from pg_trigger t
join pg_class c on c.oid = t.tgrelid
join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'app') and not t.tgisinternal and t.tgenabled = 'D';
