-- 動画の出番と切り抜き（設計書 決定記録 0096・0097）
--
-- 外の道具（顔認識のワーカー）が、保存されている動画を場面に区切り、写っている人が映っている区間（出番）を
-- 割り出して、API で書き込む。人が「切り抜き」の画面で出番を確かめ、残す範囲（切り抜き）を決める。
-- 動画はファイルの中身（SHA-256）で指す（face_detections と同じ）。時刻はすべて動画の始まりからのミリ秒。
-- 顔の特徴量（顔を数字にしたもの）は持たない。

-- 動画を調べた結果（動画 1 本に 1 行）。機械が書き、調べ直すと置き換わる
create table public.video_scans (
  id uuid primary key default gen_random_uuid(),
  video_sha256 text not null unique check (video_sha256 ~ '^[0-9a-f]{64}$'),
  -- done: 調べた  failed: 読めなかった（error に理由）
  state text not null check (state in ('done', 'failed')),
  algorithm text not null check (btrim(algorithm) <> ''),
  model text,
  duration_ms integer check (duration_ms > 0),
  width integer check (width > 0),
  height integer check (height > 0),
  -- 場面。[{ "s": 始まり, "e": 終わり, "p": [[labels の番号, 類似度], …] }]（時刻の順）
  scenes jsonb not null default '[]' check (jsonb_typeof(scenes) = 'array'),
  -- 映っている人の候補。[{ "label": 名前, "entity_id": uuid | null, "presence_ms": 映っていた長さ }]
  people jsonb not null default '[]' check (jsonb_typeof(people) = 'array'),
  -- 無音で区切った大きな区切り。[{ "s": 始まり, "e": 終わり }]
  chapters jsonb not null default '[]' check (jsonb_typeof(chapters) = 'array'),
  -- 場面の小さい画像を並べた画像。[{ "provider", "storage_key", "columns", "count", "tile_width", "tile_height" }]
  sheets jsonb not null default '[]' check (jsonb_typeof(sheets) = 'array'),
  error text,
  elapsed_ms integer check (elapsed_ms >= 0),
  scanned_at timestamptz not null default now(),
  classification public.classification not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((state = 'done') = (duration_ms is not null)),
  check ((state = 'failed') = (error is not null))
);
comment on table public.video_scans is
  '動画を調べた結果（場面の区切り・映っている人の候補・チャプター。顔の特徴量は持たない。決定記録 0096・0097）';

-- 動画ごとの、切り抜くかどうかの人の判断。行が無ければ規則（短い動画は対象外）で決まる
create table public.video_reviews (
  id uuid primary key default gen_random_uuid(),
  video_sha256 text not null unique check (video_sha256 ~ '^[0-9a-f]{64}$'),
  -- needed: 切り抜く（短くても候補に出す）  not_needed: 切り抜き対象外
  decision text not null check (decision in ('needed', 'not_needed')),
  reviewed_by uuid,
  reviewed_at timestamptz not null default now(),
  classification public.classification not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table public.video_reviews is
  '動画ごとの、切り抜くか・切り抜き対象外かの人の判断（決定記録 0097）';

-- 出番: 1 人が続けて映っている区間。機械が候補を書き、人が決める
create table public.video_appearances (
  id uuid primary key default gen_random_uuid(),
  video_sha256 text not null check (video_sha256 ~ '^[0-9a-f]{64}$'),
  entity_id uuid references public.entities (id),
  label text not null check (btrim(label) <> ''),
  start_ms integer not null check (start_ms >= 0),
  end_ms integer not null,
  -- 区間のうち、映っていた長さ
  presence_ms integer not null check (presence_ms >= 0),
  score numeric(4, 3) not null check (score between -1 and 1),
  closeup boolean not null default false,
  -- 代表のコマの時刻と、顔の枠（コマに対する割合。左・上・右・下）
  key_ms integer check (key_ms >= 0),
  key_box jsonb check (jsonb_typeof(key_box) = 'array'),
  -- pending: まだ決めていない  kept: 残した  dismissed: 見送った  rejected: 本人ではなかった
  state text not null default 'pending' check (state in ('pending', 'kept', 'dismissed', 'rejected')),
  reviewed_by uuid,
  reviewed_at timestamptz,
  classification public.classification not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_ms > start_ms),
  check ((state = 'pending') = (reviewed_at is null))
);
comment on table public.video_appearances is
  '動画の中の出番（1 人が続けて映っている区間の候補と、人が決めた結果。決定記録 0096・0097）';

create index video_appearances_video_idx on public.video_appearances (video_sha256, start_ms);
create index video_appearances_entity_idx on public.video_appearances (entity_id);

-- 切り抜き: 残すと決めた、元の動画の範囲。動画のファイルは作らない
create table public.video_clips (
  id uuid primary key default gen_random_uuid(),
  video_sha256 text not null check (video_sha256 ~ '^[0-9a-f]{64}$'),
  -- 元になった出番（人が自分で範囲を選んだときは無い）
  appearance_id uuid references public.video_appearances (id) on delete set null,
  start_ms integer not null check (start_ms >= 0),
  end_ms integer not null,
  -- 何の場面か
  memo text check (btrim(memo) <> ''),
  created_by uuid,
  classification public.classification not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_ms > start_ms)
);
comment on table public.video_clips is
  '切り抜き（元の動画の始まりと終わりの時刻と、何の場面か。動画のファイルは作らない。決定記録 0097）';

create index video_clips_video_idx on public.video_clips (video_sha256, start_ms);
create index video_clips_appearance_idx on public.video_clips (appearance_id);
create index video_clips_created_idx on public.video_clips (created_at desc);

select app.protect_table('public.video_scans');
select app.protect_table('public.video_reviews');
select app.protect_table('public.video_appearances');
select app.protect_table('public.video_clips');
