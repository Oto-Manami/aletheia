-- 出来事の付いていない画像を「紐付け」の画面で出来事に付ける（設計書 決定記録 0092）
--
-- 判断（「出来事を作った」「対象外」）は、記録漏れの候補（coverage_candidates、種類 orphan_asset）に
-- 1 枚 1 行で残す。既にある出来事に付けた画像は、紐付けがあることで済みと分かるので、行を作らない。

alter table public.coverage_candidates
  add column asset_id uuid references public.assets (id) on delete cascade;
comment on column public.coverage_candidates.asset_id is
  '出来事の付いていない画像（kind = orphan_asset）の素材。素材を消すと判断も消す';

alter table public.coverage_candidates
  add constraint coverage_candidates_orphan_asset_check
  check (kind <> 'orphan_asset' or asset_id is not null);

-- 1 枚 1 行（素材を消すときの探し先にもなる）
create unique index coverage_candidates_asset_idx on public.coverage_candidates (asset_id);

-- 「出来事を作った」の行き先の出来事を消したら、判断も消す（出来事は中身が無いときだけ消せる）
alter table public.coverage_candidates
  drop constraint coverage_candidates_event_id_fkey,
  add constraint coverage_candidates_event_id_fkey
    foreign key (event_id) references public.events (id) on delete cascade;
