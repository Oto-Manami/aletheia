-- 顔認識の判定（設計書 決定記録 0085・0087）
--
-- 外の道具（顔認識のワーカー）が、画像の中の顔と、写っている人の候補・類似度を API で書き込む。
-- 画像はファイルの中身（SHA-256）で指す。承認の前の下書きの画像も、承認した後の素材も同じ行で指せる。
-- 人が確かめた結果（採用・却下）は、素材から人物への appears の紐付けとして残す。この表は顔ごとの記録。
-- 顔の特徴量（顔を数字にしたもの）は持たない。
--
-- state:
--   pending   まだ確かめていない
--   accepted  人が確かめて、chosen_entity_id の人と決めた（候補の 1 位でない人を選んでもよい）
--   rejected  候補の人ではなかった（参照にいない人など）
--   none      画像を調べたが、候補にする顔が無かった（同じ画像を何度も調べないための印。枠は持たない）

create table public.face_detections (
  id uuid primary key default gen_random_uuid(),
  image_sha256 text not null check (image_sha256 ~ '^[0-9a-f]{64}$'),
  model text not null check (btrim(model) <> ''),
  face_index integer not null check (face_index >= 0),
  -- 顔の枠（元の画像の画素。左・上・右・下）
  bbox_left integer,
  bbox_top integer,
  bbox_right integer,
  bbox_bottom integer,
  image_width integer check (image_width > 0),
  image_height integer check (image_height > 0),
  -- 顔らしさ（顔を見つけるモデルの確信度）
  det_score numeric(4, 3) check (det_score between 0 and 1),
  -- 候補の人（類似度の高い順）。[{ "entity_id": uuid | null, "label": text, "score": number }]
  candidates jsonb not null default '[]' check (jsonb_typeof(candidates) = 'array'),
  state text not null default 'pending' check (state in ('pending', 'accepted', 'rejected', 'none')),
  chosen_entity_id uuid references public.entities (id),
  reviewed_by uuid,
  reviewed_at timestamptz,
  classification public.classification not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (image_sha256, model, face_index),
  check (
    (state = 'none') = (bbox_left is null)
    and (bbox_left is null) = (bbox_top is null)
    and (bbox_left is null) = (bbox_right is null)
    and (bbox_left is null) = (bbox_bottom is null)
  ),
  check ((state = 'accepted') = (chosen_entity_id is not null))
);
comment on table public.face_detections is
  '顔認識の判定（顔ごとの枠と、写っている人の候補・類似度。特徴量は持たない。決定記録 0085・0087）';

create index face_detections_chosen_entity_idx on public.face_detections (chosen_entity_id);
-- 確かめていない顔を、新しい順に並べる
create index face_detections_pending_idx on public.face_detections (created_at desc)
  where state = 'pending';

select app.protect_table('public.face_detections');
