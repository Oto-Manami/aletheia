-- 作業履歴（設計書 決定記録 0100）
--
-- 誰が（人・AI・仕組み）、いつ、何をしたかを、API への書き込み 1 回ごとに 1 行で残す。追記のみ。
-- AI の作業は、頼んだ人のログインで行っても AI と分かるように、AI の名前（agent）を持つ。
-- 変更の前の状態は、これまでどおり変更履歴（app.history）に残り、request_id で作業とつながる。

create table app.work_log (
  id bigint generated always as identity primary key,
  -- API への書き込み 1 回の番号。app.history の request_id と同じ値
  request_id uuid not null unique,
  worked_at timestamptz not null default now(),
  -- human: 人、ai: AI（user_id は頼んだ人）、system: Bot・収集の処理
  worker_kind text not null check (worker_kind in ('human', 'ai', 'system')),
  user_id uuid,
  agent text check (agent ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  -- 作業の種類（例 event_edit）。一覧は API が持つ
  action text not null check (action ~ '^[a-z][a-z0-9_]*$'),
  target_type text check (target_type in ('event', 'post', 'intake', 'entity')),
  target_id uuid,
  -- 作業した時点の対象の名前（消した後も分かるように残す）
  target_label text,
  -- まとめて行った作業の件数
  item_count integer not null default 1 check (item_count >= 0),
  check ((worker_kind = 'ai') = (agent is not null)),
  check (worker_kind <> 'human' or user_id is not null),
  check (target_id is null or target_type is not null)
);
comment on table app.work_log is
  '作業履歴（誰が・いつ・何をしたか。API への書き込み 1 回に 1 行。追記のみ。決定記録 0100）';

create index work_log_worker_idx on app.work_log (worker_kind, user_id, id desc);
create index work_log_target_idx on app.work_log (target_type, target_id);

alter table app.work_log enable row level security;
create policy backup_read_all on app.work_log for select to aletheia_backup using (true);
grant select on app.work_log to aletheia_backup;

create trigger work_log_append_only
  before update or delete on app.work_log
  for each row execute function app.reject_history_change();
create trigger work_log_no_truncate
  before truncate on app.work_log
  for each statement execute function app.reject_history_change();

-- 変更履歴に、どの作業で変わったかと、AI の名前を足す（この変更より前の行は null）
alter table app.history add column request_id uuid;
alter table app.history add column agent text;
comment on column app.history.request_id is 'どの作業で変わったか（app.work_log の request_id）';
comment on column app.history.agent is 'AI が変えたときの、AI の名前（changed_by は頼んだ人）';
create index history_request_idx on app.history (request_id) where request_id is not null;

-- 本文を伏せる条件は今の定義（20261106000002）と同じ。足すのは request_id と agent だけ
create or replace function app.record_history() returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  claims jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_old jsonb := to_jsonb(old);
begin
  if tg_table_schema = 'public' and tg_table_name = 'intake_items'
     and v_old ->> 'state' in ('triage', 'discarded') then
    v_old := v_old || jsonb_build_object('draft', '{"redacted": true}'::jsonb, 'staged_files', '[]'::jsonb);
  end if;
  insert into app.history
    (table_schema, table_name, row_id, operation, old_row, changed_by, request_id, agent)
  values (
    tg_table_schema,
    tg_table_name,
    coalesce(v_old ->> 'id', v_old ->> 'user_id')::uuid,
    tg_op,
    v_old,
    (claims ->> 'sub')::uuid,
    (claims ->> 'request_id')::uuid,
    claims ->> 'agent'
  );
  return null;
end;
$$;
