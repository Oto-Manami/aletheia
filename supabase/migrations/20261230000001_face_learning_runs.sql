-- 顔認識の参照を育てるのを試した記録（設計書 決定記録 0093・0100）
--
-- 外の道具（顔認識のワーカー）は、人が確かめた顔から参照（見比べる顔）を育て、取っておいた答え合わせの顔と
-- 画像で良くなったときだけ切り替える。試すたびに 1 行、同じ顔・画像で比べた数を API で書き込む。
-- 作業者・運営者が「顔認識」の「精度」で、確かめた結果でどれだけ良くなったかを見る。
-- 数だけを持ち、顔の特徴量・画像は持たない。

create table public.face_learning_runs (
  id uuid primary key default gen_random_uuid(),
  tried_at timestamptz not null,
  model text not null check (btrim(model) <> ''),
  -- 候補にする類似度の下限（答え合わせに使った値）
  threshold numeric(4, 3) not null check (threshold between -1 and 1),
  -- 参照の版（null は公式の写真だけ）。切り替えなければ前と後は同じ
  version_before text,
  version_after text,
  adopted boolean not null,
  -- 試した中でいちばん良かったもの。official: 公式の写真だけに戻す  references: 参照だけを足す
  -- negatives: 「違う」の見本だけを足す  both: 両方
  method text check (method in ('official', 'references', 'negatives', 'both')),
  -- 試した時点の、確かめた顔の数と、次に試すまでに要る数
  judged integer not null check (judged >= 0),
  next_after integer not null check (next_after > 0),
  -- 答え合わせに使った、人が確かめた顔の数
  holdout_faces integer not null check (holdout_faces >= 0),
  -- 見落としを測るのに使った、人が付けた「写っている人」の数（画像と人の組）
  tagged_people integer not null default 0 check (tagged_people >= 0),
  -- 同じ顔・画像で比べた数。{ "official" | "current" | "candidate": { "hits", "wrong", "missed", "found" } }
  -- （found は、写っていると分かっている人を候補に出せた数）
  results jsonb not null check (jsonb_typeof(results) = 'object'),
  -- 人ごとの内訳。[{ "label", "entity_id", "references", "negatives", "faces", "hits": {…}, "wrong": {…},
  -- "tagged", "found": {…} }]
  people jsonb not null default '[]' check (jsonb_typeof(people) = 'array'),
  classification public.classification not null default 'private',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- 同じ結果を送り直しても増えない（新しい順に並べるのにも使う）
  unique (tried_at, model)
);
comment on table public.face_learning_runs is
  '顔認識の参照を育てるのを試した記録（同じ顔・画像で比べた数。特徴量は持たない。決定記録 0093・0100）';

select app.protect_table('public.face_learning_runs');
