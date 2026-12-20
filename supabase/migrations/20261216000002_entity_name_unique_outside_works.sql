-- 人物・グループなど作品以外は、細かい種類（subtype）が違っても同じ名前を持てないようにする
--
-- 名前の重複を種類（subtype）ごとに判定するのは作品だけ（同じ名前の楽曲とシングルを持つため。設計書 決定記録 0059）。
-- これまでは全種類に効いていたため、細かい種類の無い人物「A」と `member` の人物「A」を別々に作れた。
-- 人物が 2 つに分かれると、紐付け・言及の検出・出演が割れる。作品以外は種類と名前で判定する。
-- 統合済み（merged_into のある行）は、統合先への案内として残る名前なので数えない。

-- 作品以外で、同じ種類・同じ名前のものが既にあれば止める（どちらに統合するかを先に決める）
do $$
declare
  found text;
begin
  select string_agg(format('%s「%s」（%s 件）', type, name, n), '、')
  into found
  from (
    select type, min(canonical_name) as name, count(*) as n
    from public.entities
    where type <> 'work' and merged_into is null
    group by type, normalized_name
    having count(*) > 1
  ) d;
  if found is not null then
    raise exception '作品以外で、同じ種類・同じ名前のものがあります。先に統合してください: %', found;
  end if;
end $$;

drop index public.entities_type_subtype_name_key;

create unique index entities_work_subtype_name_key
  on public.entities (type, coalesce(subtype, ''), normalized_name)
  where type = 'work';
comment on index public.entities_work_subtype_name_key is
  '作品は、同じ細かい種類で同じ名前（正規化したもの）は 1 つだけ（決定記録 0059）';

create unique index entities_type_name_key
  on public.entities (type, normalized_name)
  where type <> 'work' and merged_into is null;
comment on index public.entities_type_name_key is
  '作品以外は、細かい種類が違っても同じ種類で同じ名前（正規化したもの）は 1 つだけ。統合済みの行は数えない';
