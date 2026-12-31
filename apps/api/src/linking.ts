// 紐付け: 出来事の付いていない画像を、出来事に付ける（設計書 決定記録 0092）
//
// | メソッド | パス               | 内容                                                                              |
// |----------|--------------------|-----------------------------------------------------------------------------------|
// | GET      | /linking           | 記事の一覧（?tab=todo|done・target=all|own|subject・kind=・event_id=・strong=1・sort=） |
// | GET      | /linking/posts/:id | 記事の画像と、出来事の候補（並べ方の手がかりと、代表の写真つき）                  |
// | POST     | /linking/link      | 画像を出来事に付ける（about。同じ中身の画像にも付ける）。created で「出来事を作った」も残す |
// | POST     | /linking/unlink    | 画像から出来事への紐付けを外す                                                    |
// | POST     | /linking/unrelated | 画像を「関係ない」にする                                                          |
// | POST     | /linking/undo      | 「関係ない」の判断を取り消す（「出来事を作った」は、紐付けを外すと消える）          |
//
// - 対象は承認済みの画像で、本人の投稿の画像か、本人が写っている・撮影した画像（採用済みの紐付け）。
//   投稿にも画像にも出来事の紐付けが無く、「関係ない」と答えていないもの。記事に出来事が付いていれば、
//   記事の画像はすべてその出来事のものとして扱い、対象にしない
// - 候補は規則で並べる（AI は使わない。設計書 決定記録 0011）。手がかりは候補の横に出す
// - 日程を持つまとまり（ツアーなど）は 1 行にまとめ、行の中で日程を選べるようにする（決定記録 0094）
// - 「関係ない」「出来事を作った」は記録漏れの候補（coverage_candidates、種類 orphan_asset）に 1 枚 1 行で残す

import type { Database } from "@aletheia/db/client";
import { SIMILAR_IMAGE_DISTANCE } from "@aletheia/intake";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { sql } from "kysely";
import { z } from "zod";
import { type AuthEnv, assertWorker } from "./auth.ts";
import { inTransaction, parse, SCHEDULE_PARENT_KINDS, userIdOf } from "./events.ts";
import { archiveSubject } from "./songs.ts";
import { originOfWork } from "./work-log.ts";

/** 候補にする出来事を、投稿の日付から何か月さかのぼるか */
export const LINKING_MONTHS_BEFORE = 3;
/** 記事のカードに出す候補の数 */
const CANDIDATE_LIMIT = 8;
/** 一覧の 1 回分 */
const LIST_LIMIT = 200;
/** 写真を撮る場ではない出来事の種類（候補にしない） */
const NOT_OCCASIONS = ["announcement", "recognition"] as const;

/** 名前の正規化（データベースの app.normalize_name と同じ: NFKC・小文字・空白の除去） */
export function normalizeName(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, "");
}

// ---------------------------------------------------------------------------
// 対象の画像
// ---------------------------------------------------------------------------

interface TargetImage {
  asset_id: string;
  post_id: string;
  sha256: string | null;
  phash: string | null;
  position: number | null;
  file_asset_id: string | null;
  own: boolean;
  /** 画像から出来事への紐付け（採用済み）がある */
  linked: boolean;
  /** 記録漏れの候補の判断（out_of_scope・event_created） */
  decision: string | null;
  answered_at: string | null;
}

const answered = (i: TargetImage) => i.linked || i.decision === "out_of_scope";

/** データベースから Date で返る日時を、ISO 8601 の文字にそろえる */
function iso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return typeof value === "string" ? value : null;
}

/** 本人に関わる、記事に出来事の付いていない画像（表示できる原本のあるものだけ） */
async function targetImages(
  db: Database,
  subjectId: string,
  postId?: string,
): Promise<TargetImage[]> {
  const { rows } = await sql<TargetImage>`
    select * from (
      select a.id as asset_id, a.post_id, a.sha256, a.phash, a.position,
        case
          when exists (
            select 1 from public.asset_files f where f.asset_id = a.id and f.variant = 'original'
          ) then a.id
          else (
            select b.id from public.assets b
            join public.asset_files bf on bf.asset_id = b.id and bf.variant = 'original'
            where a.sha256 is not null and b.sha256 = a.sha256 and b.media_type = 'image'
            limit 1
          )
        end as file_asset_id,
        exists (
          select 1 from public.links l
          where l.from_type = 'post' and l.from_id = a.post_id and l.to_type = 'entity'
            and l.to_id = ${subjectId} and l.role = 'author' and l.review_state = 'accepted'
        ) as own,
        exists (
          select 1 from public.links l
          where l.from_type = 'asset' and l.from_id = a.id and l.to_type in ('event', 'event_item')
            and l.review_state = 'accepted'
        ) as linked,
        (select c.state from public.coverage_candidates c
          where c.asset_id = a.id and c.kind = 'orphan_asset') as decision,
        greatest(
          (select max(l.reviewed_at) from public.links l
            where l.from_type = 'asset' and l.from_id = a.id and l.to_type = 'event'
              and l.review_state = 'accepted'),
          (select c.decided_at from public.coverage_candidates c
            where c.asset_id = a.id and c.kind = 'orphan_asset')
        ) as answered_at
      from public.assets a
      where a.media_type = 'image' and a.post_id is not null
        ${postId ? sql`and a.post_id = ${postId}` : sql``}
        and (
          exists (
            select 1 from public.links l
            where l.from_type = 'post' and l.from_id = a.post_id and l.to_type = 'entity'
              and l.to_id = ${subjectId} and l.role = 'author' and l.review_state = 'accepted'
          )
          or exists (
            select 1 from public.links l
            where l.from_type = 'asset' and l.from_id = a.id and l.to_type = 'entity'
              and l.to_id = ${subjectId} and l.role in ('appears', 'photographer')
              and l.review_state = 'accepted'
          )
        )
        and not exists (
          select 1 from public.links l
          where l.from_type = 'post' and l.from_id = a.post_id and l.to_type in ('event', 'event_item')
            and l.review_state = 'accepted'
        )
    ) t
    where t.file_asset_id is not null
    order by t.post_id, t.position nulls last, t.asset_id
  `.execute(db);
  return rows.map((r) => ({ ...r, answered_at: iso(r.answered_at) }));
}

/** 出来事の付いていない画像の数（メニュー・ダッシュボード） */
export async function countUnlinkedImages(db: Database): Promise<number> {
  const subject = await archiveSubject(db);
  if (!subject) return 0;
  const images = await targetImages(db, subject.id);
  return images.filter((i) => !answered(i)).length;
}

// ---------------------------------------------------------------------------
// 記事と候補の出来事
// ---------------------------------------------------------------------------

interface PostRow {
  id: string;
  title: string | null;
  url: string | null;
  published_at: string | null;
  published_on: string | null;
  channel_name: string;
  channel_kind: string;
  author_name: string | null;
  text: string | null;
}

async function postsOf(db: Database, ids: string[]): Promise<PostRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await sql<PostRow>`
    select p.id, public.display_title(p) as title, p.url, p.published_at,
      p.published_on::text, ch.name as channel_name, ch.kind as channel_kind,
      (select e.canonical_name from public.links l join public.entities e on e.id = l.to_id
        where l.from_type = 'post' and l.from_id = p.id and l.to_type = 'entity'
          and l.role = 'author' and l.review_state = 'accepted'
        order by l.created_at limit 1) as author_name,
      (select string_agg(t.content, ${"\n"} order by a.position nulls last, t.text_type)
        from public.assets a join public.asset_texts t on t.asset_id = a.id
        where a.post_id = p.id and t.text_type in ('body', 'caption')) as text
    from public.posts p join public.channels ch on ch.id = p.channel_id
    where p.id = any(${ids}::uuid[])
  `.execute(db);
  return rows.map((r) => ({ ...r, published_at: iso(r.published_at) }));
}

export interface LinkingEvent {
  id: string;
  title: string | null;
  kind: string;
  starts_on: string | null;
  ends_on: string | null;
  date_precision: string | null;
  parent_id: string | null;
  parent_title: string | null;
  part: string | null;
}

interface EventRow extends LinkingEvent {
  aliases: string[] | null;
  parent_aliases: string[] | null;
  venue_names: string[] | null;
  work_names: string[] | null;
  song_names: string[] | null;
  people: string[] | null;
  /** 本人の出演の状態（日程は親の出来事のもの） */
  subject_status: string | null;
  status_event_id: string;
  /** 日程を持つまとまり（ツアーなど）の日程 */
  is_schedule: boolean;
  /** 日程を持つまとまり（候補では 1 行にまとめ、日程を行の中で選ぶ。決定記録 0094） */
  is_group: boolean;
}

/**
 * 候補になる出来事（日付が日まで分かるもの。本人が出ていない・中止のもの、公式発表・受賞を除く）。
 * 日程が期間に入るまとまりも、まとまりの日付の精度によらず入れる（候補で 1 行にまとめる。決定記録 0094）
 */
async function candidateEvents(
  db: Database,
  subjectId: string,
  from: string,
  to: string,
): Promise<EventRow[]> {
  const parentKinds = sql.join(SCHEDULE_PARENT_KINDS.map((k) => sql`${k}`));
  const { rows } = await sql<EventRow>`
    with ev as (
      select e.*,
        (e.parent_id is not null and e.kind <> 'episode' and exists (
          select 1 from public.events sp where sp.id = e.parent_id and sp.kind in (${parentKinds})
        )) as is_schedule,
        (e.kind in (${parentKinds}) and exists (
          select 1 from public.events ch where ch.parent_id = e.id and ch.kind <> 'episode'
        )) as is_group
      from public.events e
      -- 写真を撮る場ではないもの（公式発表・受賞）は候補にしない
      where e.kind not in (${sql.join(NOT_OCCASIONS.map((k) => sql`${k}`))})
        and (
          (e.starts_on is not null
            and e.date_precision in ('day', 'minute', 'second')
            and coalesce(e.ends_on, e.starts_on) >= ${from}::date
            and e.starts_on <= ${to}::date)
          or (e.kind in (${parentKinds}) and exists (
            select 1 from public.events ch
            where ch.parent_id = e.id and ch.kind <> 'episode' and ch.starts_on is not null
              and ch.date_precision in ('day', 'minute', 'second')
              and coalesce(ch.ends_on, ch.starts_on) >= ${from}::date
              and ch.starts_on <= ${to}::date
          ))
        )
    )
    select ev.id, ev.title, ev.kind, ev.starts_on::text, ev.ends_on::text, ev.date_precision::text,
      ev.parent_id, pe.title as parent_title, ev.attributes ->> 'part' as part,
      ev.is_schedule, ev.is_group,
      (select array_agg(x) from jsonb_array_elements_text(
        case when jsonb_typeof(ev.attributes -> 'aliases') = 'array' then ev.attributes -> 'aliases'
          else '[]'::jsonb end) x) as aliases,
      (select array_agg(x) from jsonb_array_elements_text(
        case when jsonb_typeof(pe.attributes -> 'aliases') = 'array' then pe.attributes -> 'aliases'
          else '[]'::jsonb end) x) as parent_aliases,
      (select array_remove(array[v.canonical_name] || v.aliases, null)
        from public.entities v where v.id = coalesce(ev.venue_id, pe.venue_id)) as venue_names,
      (select array_remove(array[w.canonical_name] || w.aliases, null)
        from public.entities w where w.id = coalesce(ev.work_id, pe.work_id)) as work_names,
      (select array_agg(distinct s.canonical_name)
        from public.event_items i join public.entities s on s.id = i.work_id
        where i.event_id = ev.id) as song_names,
      -- 出演者（グループなら、そのメンバーも）。出ていない・中止は除く
      (select array_agg(distinct x) from (
        select p.entity_id as x from public.event_participants p
        where p.event_id in (ev.id, ev.parent_id) and p.review_state = 'accepted'
          and p.status not in ('not_appearing', 'cancelled')
        union
        select r.subject_id from public.event_participants p
        join public.entity_relations r on r.object_id = p.entity_id and r.relation = 'member_of'
          and r.review_state <> 'rejected'
        where p.event_id in (ev.id, ev.parent_id) and p.review_state = 'accepted'
          and p.status not in ('not_appearing', 'cancelled')
      ) m) as people,
      (select p.status from public.event_participants p
        where p.event_id = case when ev.is_schedule then ev.parent_id else ev.id end
          and p.entity_id = ${subjectId} and p.review_state = 'accepted'
        order by p.created_at limit 1) as subject_status,
      case when ev.is_schedule then ev.parent_id else ev.id end as status_event_id
    from ev
    left join public.events pe on pe.id = ev.parent_id
  `.execute(db);
  return rows.filter(
    (e) => e.subject_status !== "not_appearing" && e.subject_status !== "cancelled",
  );
}

/** 画像の写っている人（本人を除く、採用済み） */
async function peopleInImages(
  db: Database,
  assetIds: string[],
  subjectId: string,
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>();
  if (assetIds.length === 0) return map;
  const rows = await db
    .selectFrom("links")
    .select(["from_id", "to_id"])
    .where("from_type", "=", "asset")
    .where("from_id", "in", assetIds)
    .where("to_type", "=", "entity")
    .where("role", "=", "appears")
    .where("review_state", "=", "accepted")
    .where("to_id", "<>", subjectId)
    .execute();
  for (const r of rows) map.set(r.from_id, [...(map.get(r.from_id) ?? []), r.to_id]);
  return map;
}

interface LinkedImage {
  sha256: string | null;
  phash: string | null;
  event_id: string;
}

/** 出来事に付いている画像（画像からでも、記事からでも）。同じ画像の手がかりに使う */
async function eventImages(db: Database, eventIds: string[]): Promise<LinkedImage[]> {
  if (eventIds.length === 0) return [];
  const { rows } = await sql<LinkedImage>`
    select distinct a.sha256, a.phash, l.to_id as event_id
    from public.links l
    join public.assets a
      on a.media_type = 'image'
      and ((l.from_type = 'asset' and a.id = l.from_id) or (l.from_type = 'post' and a.post_id = l.from_id))
    where l.to_type = 'event' and l.review_state = 'accepted' and l.to_id = any(${eventIds}::uuid[])
      and (a.sha256 is not null or a.phash is not null)
  `.execute(db);
  return rows;
}

/** 16 進の見た目のハッシュを、32 ビットずつの数にする */
function hashWords(hex: string): number[] {
  const words: number[] = [];
  for (let i = 0; i < hex.length; i += 8)
    words.push(Number.parseInt(hex.slice(i, i + 8), 16) >>> 0);
  return words;
}

function popcount(n: number): number {
  let v = n - ((n >>> 1) & 0x55555555);
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

function wordsDistance(a: number[], b: number[]): number {
  if (a.length !== b.length) return Number.POSITIVE_INFINITY;
  let d = 0;
  for (let i = 0; i < a.length; i++) d += popcount(((a[i] ?? 0) ^ (b[i] ?? 0)) >>> 0);
  return d;
}

export interface Reason {
  kind: "name" | "title_part" | "same_image" | "song" | "people" | "used" | "date";
  strength: "strong" | "medium" | "weak";
  text: string;
}

/** まとまりの行の中の日程 */
export interface ScheduleOption {
  event: LinkingEvent;
  reasons: Reason[];
  days_after: number;
  used_in_post: boolean;
  /** 行の中で、いちばん当てはまりそうな日程（日程が 2 つ以上のとき） */
  best: boolean;
}

export interface ScoredCandidate {
  event: LinkingEvent;
  score: number;
  strong: boolean;
  /** 投稿の日付から見て、出来事（の終わり）が何日前か。出来事が後なら負 */
  days_after: number;
  reasons: Reason[];
  used_in_post: boolean;
  subject_status: string | null;
  status_event_id: string;
  /** 日程を持つまとまりの行なら、期間に入る日程（日付の順）。ほかは空 */
  schedules: ScheduleOption[];
}

const DAY = 24 * 60 * 60 * 1000;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);

function minusMonths(date: string, months: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  return d.toISOString().slice(0, 10);
}
function plusDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** 題名を区切った語のうち、4 文字以上のもの（「ひなくり2026」など。正規化済み） */
function titleParts(title: string | null): string[] {
  if (!title) return [];
  return title
    .normalize("NFKC")
    .toLowerCase()
    .split(/[\s\u3000・／/|｜「」『』【】()（）、,.!！?？〜~:：-]+/u)
    .filter((w) => [...w].length >= 4);
}

const MIN_NAME_LENGTH = 2;
const names = (...lists: (readonly (string | null)[] | null)[]) => [
  ...new Set(
    lists
      .flatMap((l) => l ?? [])
      .filter((n): n is string => !!n)
      .map(normalizeName)
      .filter((n) => [...n].length >= MIN_NAME_LENGTH),
  ),
];

interface ScoreInput {
  post: { published_on: string | null; text: string | null };
  images: { asset_id: string; sha256: string | null; phash: string | null }[];
  people: Map<string, string[]>;
  linked: LinkedImage[];
  /** この記事のほかの画像に、もう付けた出来事 */
  used: Set<string>;
}

const WEIGHT = { strong: 3, medium: 1.5, weak: 0 } as const;
const STRENGTH_ORDER = { strong: 0, medium: 1, weak: 2 } as const;
const dateScoreOf = (daysAfter: number) => (daysAfter < 0 ? 0.5 : 1 / (1 + daysAfter / 7));
const scoreOf = (reasons: Reason[], used: boolean, dateScore: number) =>
  reasons.reduce((s, r) => s + WEIGHT[r.strength], 0) + (used ? 0.5 : 0) + dateScore;
const rounded = (n: number) => Math.round(n * 100) / 100;

function refOf(e: EventRow): LinkingEvent {
  return {
    id: e.id,
    title: e.title,
    kind: e.kind,
    starts_on: e.starts_on,
    ends_on: e.ends_on,
    date_precision: e.date_precision,
    parent_id: e.parent_id,
    parent_title: e.parent_title,
    part: e.part,
  };
}

/** 記事に対する、出来事ごとの点と手がかり（点の高い順）。日程を持つまとまりは 1 行にまとめる（決定記録 0094） */
export function scoreCandidates(input: ScoreInput, events: EventRow[]): ScoredCandidate[] {
  const date = input.post.published_on;
  if (!date) return [];
  const from = minusMonths(date, LINKING_MONTHS_BEFORE);
  const to = plusDays(date, 1);
  const text = normalizeName(input.post.text ?? "");
  const shas = new Set(input.images.map((i) => i.sha256).filter((s): s is string => !!s));
  const hashes = input.images
    .map((i) => i.phash)
    .filter((h): h is string => !!h)
    .map(hashWords);
  const people = new Set(input.images.flatMap((i) => input.people.get(i.asset_id) ?? []));
  const linkedByEvent = new Map<string, LinkedImage[]>();
  for (const l of input.linked) {
    linkedByEvent.set(l.event_id, [...(linkedByEvent.get(l.event_id) ?? []), l]);
  }

  /** 日付の近さを除く手がかり */
  const reasonsOf = (e: EventRow): Reason[] => {
    const reasons: Reason[] = [];
    // 本文・ハッシュタグの名前（題名・別名・会場・作品）
    const nameHit = names(
      [e.title, e.parent_title],
      e.aliases,
      e.parent_aliases,
      e.venue_names,
      e.work_names,
    ).find((n) => text.includes(n));
    if (nameHit) reasons.push({ kind: "name", strength: "strong", text: `本文に「${nameHit}」` });
    else {
      const part = names(titleParts(e.title), titleParts(e.parent_title)).find((n) =>
        text.includes(n),
      );
      if (part) reasons.push({ kind: "title_part", strength: "medium", text: `本文に「${part}」` });
    }
    // 同じ画像（同じ中身か、見た目のハッシュが近いもの）がその出来事に付いている
    const linked = linkedByEvent.get(e.id) ?? [];
    const sameImage = linked.some(
      (l) =>
        (l.sha256 && shas.has(l.sha256)) ||
        (l.phash &&
          hashes.some(
            (h) => wordsDistance(h, hashWords(l.phash as string)) <= SIMILAR_IMAGE_DISTANCE,
          )),
    );
    if (sameImage) {
      reasons.push({
        kind: "same_image",
        strength: "strong",
        text: "同じ画像がこの出来事に付いている",
      });
    }
    const song = names(e.song_names).find((n) => text.includes(n));
    if (song) reasons.push({ kind: "song", strength: "medium", text: `本文に曲名「${song}」` });
    const overlap = (e.people ?? []).filter((p) => people.has(p)).length;
    if (overlap > 0) {
      reasons.push({
        kind: "people",
        strength: "medium",
        text: `写っている人が出演者と重なる（${overlap} 人）`,
      });
    }
    if (input.used.has(e.id)) {
      reasons.push({ kind: "used", strength: "medium", text: "この投稿でもう付けた" });
    }
    return reasons;
  };

  /** 期間に入る出来事 1 つの点 */
  const one = (e: EventRow): ScoredCandidate | null => {
    const end = e.ends_on ?? e.starts_on;
    if (!e.starts_on || !end || end < from || e.starts_on > to) return null;
    const reasons = reasonsOf(e);
    const daysAfter = daysBetween(end, date);
    if (daysAfter <= 1) {
      reasons.push({
        kind: "date",
        strength: "weak",
        text: daysAfter < 0 ? "投稿の翌日" : daysAfter === 0 ? "投稿と同じ日" : "投稿の前日",
      });
    }
    const used = input.used.has(e.id);
    return {
      event: refOf(e),
      score: rounded(scoreOf(reasons, used, dateScoreOf(daysAfter))),
      strong: reasons.some((r) => r.strength === "strong"),
      days_after: daysAfter,
      reasons,
      used_in_post: used,
      subject_status: e.subject_status,
      status_event_id: e.status_event_id,
      schedules: [],
    };
  };

  const groups = new Map(events.filter((e) => e.is_group).map((e) => [e.id, e]));
  const days = new Map<string, ScoredCandidate[]>();
  const out: ScoredCandidate[] = [];
  for (const e of events) {
    if (e.is_group) continue;
    const c = one(e);
    if (!c) continue;
    if (e.is_schedule && e.parent_id && groups.has(e.parent_id)) {
      days.set(e.parent_id, [...(days.get(e.parent_id) ?? []), c]);
    } else out.push(c);
  }
  // まとまりは、期間に入る日程があるときだけ 1 行にする。行の点と手がかりは、まとまりと日程のうち高いもの
  for (const [id, g] of groups) {
    const list = days.get(id);
    if (!list?.length) continue;
    const best = [...list].sort(byScore)[0] as ScoredCandidate;
    const own = reasonsOf(g);
    const usedOwn = input.used.has(g.id);
    const seen = new Set<string>();
    const reasons = [...own, ...list.flatMap((d) => d.reasons.filter((r) => r.kind !== "date"))]
      .concat(best.reasons.filter((r) => r.kind === "date"))
      .filter((r) => {
        const key = `${r.kind}:${r.text}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .sort((a, b) => STRENGTH_ORDER[a.strength] - STRENGTH_ORDER[b.strength]);
    out.push({
      event: refOf(g),
      score: rounded(Math.max(scoreOf(own, usedOwn, dateScoreOf(best.days_after)), best.score)),
      strong: reasons.some((r) => r.strength === "strong"),
      days_after: best.days_after,
      reasons,
      used_in_post: usedOwn || list.some((d) => d.used_in_post),
      subject_status: g.subject_status,
      status_event_id: g.status_event_id,
      schedules: list
        .sort(
          (a, b) =>
            (a.event.starts_on ?? "").localeCompare(b.event.starts_on ?? "") ||
            a.event.id.localeCompare(b.event.id),
        )
        .map((d) => ({
          event: d.event,
          reasons: d.reasons,
          days_after: d.days_after,
          used_in_post: d.used_in_post,
          best: list.length > 1 && d === best,
        })),
    });
  }
  return out.sort(byScore);
}

/** 点の高い順。同じ点なら新しい出来事を先に */
function byScore(a: ScoredCandidate, b: ScoredCandidate): number {
  return (
    b.score - a.score ||
    (b.event.starts_on ?? "").localeCompare(a.event.starts_on ?? "") ||
    a.event.id.localeCompare(b.event.id)
  );
}

/** 出来事の名前と日付（絞り込みの選択肢に出す） */
async function eventsById(db: Database, ids: string[]): Promise<LinkingEvent[]> {
  const { rows } = await sql<LinkingEvent>`
    select e.id, e.title, e.kind, e.starts_on::text, e.ends_on::text, e.date_precision::text,
      e.parent_id, pe.title as parent_title, e.attributes ->> 'part' as part
    from public.events e left join public.events pe on pe.id = e.parent_id
    where e.id = any(${ids}::uuid[])
  `.execute(db);
  return rows;
}

/**
 * 候補の出来事の代表の写真（衣装や会場を見比べるため）。その出来事に付いている画像（画像からでも、記事からでも）
 * を先に、無ければ関わる出来事（まとまりの行なら日程、日程ならまとまり）に付いている画像から 1 枚。本人が
 * 写っているもの、新しい投稿のものを先にする。いま開いている記事の画像は使わない
 */
async function coverImages(
  db: Database,
  events: { id: string; related: string[] }[],
  subjectId: string,
  postId: string,
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const pairs = events.flatMap((e) => [e.id, ...e.related].map((r) => [e.id, r] as const));
  if (pairs.length === 0) return map;
  const { rows } = await sql<{ event_id: string; file_asset_id: string }>`
    with cand as (
      select * from unnest(${pairs.map((p) => p[0])}::uuid[], ${pairs.map((p) => p[1])}::uuid[])
        as c(event_id, related_id)
    )
    select distinct on (cand.event_id) cand.event_id, img.file_asset_id
    from cand
    join lateral (
      select l.to_id, p.published_at,
        case
          when exists (
            select 1 from public.asset_files f where f.asset_id = a.id and f.variant = 'original'
          ) then a.id
          else (
            select b.id from public.assets b
            join public.asset_files bf on bf.asset_id = b.id and bf.variant = 'original'
            where a.sha256 is not null and b.sha256 = a.sha256 and b.media_type = 'image'
            limit 1
          )
        end as file_asset_id,
        exists (
          select 1 from public.links s
          where s.from_type = 'asset' and s.from_id = a.id and s.to_type = 'entity'
            and s.to_id = ${subjectId} and s.role = 'appears' and s.review_state = 'accepted'
        ) as with_subject
      from public.links l
      join public.assets a
        on a.media_type = 'image'
        and ((l.from_type = 'asset' and a.id = l.from_id) or (l.from_type = 'post' and a.post_id = l.from_id))
      join public.posts p on p.id = a.post_id
      where l.to_type = 'event' and l.review_state = 'accepted' and l.to_id = cand.related_id
        and a.post_id <> ${postId}
    ) img on img.file_asset_id is not null
    order by cand.event_id, (img.to_id = cand.event_id) desc, img.with_subject desc,
      img.published_at desc nulls last, img.file_asset_id
  `.execute(db);
  for (const r of rows) map.set(r.event_id, r.file_asset_id);
  return map;
}

/** 画像ごとの、付いている出来事（画像からの紐付け） */
async function imageEvents(db: Database, assetIds: string[]): Promise<Map<string, LinkingEvent[]>> {
  const map = new Map<string, LinkingEvent[]>();
  if (assetIds.length === 0) return map;
  const { rows } = await sql<LinkingEvent & { asset_id: string }>`
    select l.from_id as asset_id, e.id, e.title, e.kind, e.starts_on::text, e.ends_on::text,
      e.date_precision::text, e.parent_id, pe.title as parent_title, e.attributes ->> 'part' as part
    from public.links l
    join public.events e on e.id = l.to_id
    left join public.events pe on pe.id = e.parent_id
    where l.from_type = 'asset' and l.from_id = any(${assetIds}::uuid[]) and l.to_type = 'event'
      and l.review_state = 'accepted'
    order by e.starts_on, e.id
  `.execute(db);
  for (const { asset_id, ...e } of rows) map.set(asset_id, [...(map.get(asset_id) ?? []), e]);
  return map;
}

// ---------------------------------------------------------------------------
// 書き込み
// ---------------------------------------------------------------------------

/** 選んだ画像と、同じ中身（SHA-256）の画像 */
async function withSameContent(
  db: Pick<Database, "selectFrom">,
  assetIds: string[],
): Promise<{ id: string; classification: "public" | "private"; selected: boolean }[]> {
  const chosen = await db
    .selectFrom("assets")
    .select(["id", "sha256", "classification", "media_type"])
    .where("id", "in", assetIds)
    .execute();
  if (chosen.length !== new Set(assetIds).size || chosen.some((a) => a.media_type !== "image")) {
    throw new HTTPException(404, { message: "画像が見つかりません" });
  }
  const shas = chosen.map((a) => a.sha256).filter((s): s is string => !!s);
  const same =
    shas.length > 0
      ? await db
          .selectFrom("assets")
          .select(["id", "classification"])
          .where("sha256", "in", shas)
          .where("media_type", "=", "image")
          .where("id", "not in", assetIds)
          .execute()
      : [];
  return [
    ...chosen.map((a) => ({ id: a.id, classification: a.classification, selected: true })),
    ...same.map((a) => ({ id: a.id, classification: a.classification, selected: false })),
  ];
}

const assetIdsBody = z.array(z.uuid()).min(1).max(100);
const linkBody = z.object({
  asset_ids: assetIdsBody,
  event_id: z.uuid(),
  /** 「新しい出来事を作る」から付けたとき（記録漏れの発見として残す） */
  created: z.boolean().optional(),
});
const unlinkBody = z.object({ asset_id: z.uuid(), event_id: z.uuid() });
const unrelatedBody = z.object({ asset_ids: assetIdsBody });
const undoBody = z.object({ asset_id: z.uuid() });

const SORTS = ["published_desc", "published_asc", "strength", "remaining"] as const;
const listQuery = z.object({
  tab: z.enum(["todo", "done"]).default("todo"),
  target: z.enum(["all", "own", "subject"]).default("all"),
  kind: z.string().trim().max(50).optional(),
  event_id: z.uuid().optional(),
  strong: z.enum(["1"]).optional(),
  sort: z.enum(SORTS).default("published_desc"),
});

export function registerLinkingRoutes(app: Hono<AuthEnv>, db: Database): void {
  /** 記事の一覧と、絞り込みの選択肢の数 */
  app.get("/linking", async (c) => {
    assertWorker(c.get("actor"));
    const q = listQuery.safeParse(c.req.query());
    if (!q.success) throw new HTTPException(400, { message: "条件が正しくありません" });
    const { tab, target, kind, event_id, strong, sort } = q.data;
    const subject = await archiveSubject(db);
    const empty = { total: 0, items: [], kinds: [], events: [], counts: { todo: 0, done: 0 } };
    if (!subject) return c.json(empty);

    const images = await targetImages(db, subject.id);
    const byPost = new Map<string, TargetImage[]>();
    for (const i of images) byPost.set(i.post_id, [...(byPost.get(i.post_id) ?? []), i]);
    const remainingOf = (list: TargetImage[]) => list.filter((i) => !answered(i)).length;
    const todoIds = [...byPost].filter(([, l]) => remainingOf(l) > 0).map(([id]) => id);
    const doneIds = [...byPost]
      .filter(([, l]) => remainingOf(l) === 0 && l.some((i) => i.linked || i.decision))
      .map(([id]) => id);
    const tabIds = tab === "todo" ? todoIds : doneIds;

    const posts = await postsOf(db, tabIds);
    const dates = posts
      .map((p) => p.published_on)
      .filter((d): d is string => !!d)
      .sort();
    const events =
      dates.length > 0
        ? await candidateEvents(
            db,
            subject.id,
            minusMonths(dates[0] as string, LINKING_MONTHS_BEFORE),
            plusDays(dates.at(-1) as string, 1),
          )
        : [];
    const postImages = posts.flatMap((p) => byPost.get(p.id) ?? []);
    const people = await peopleInImages(
      db,
      postImages.map((i) => i.asset_id),
      subject.id,
    );
    const linked = await eventImages(
      db,
      events.map((e) => e.id),
    );
    const used = await imageEvents(
      db,
      postImages.map((i) => i.asset_id),
    );

    const rows = posts.map((p) => {
      const list = byPost.get(p.id) ?? [];
      const open = tab === "todo" ? list.filter((i) => !answered(i)) : list;
      const candidates = scoreCandidates(
        {
          post: p,
          images: open,
          people,
          linked,
          used: new Set(list.flatMap((i) => (used.get(i.asset_id) ?? []).map((e) => e.id))),
        },
        events,
      );
      const best = candidates[0] ?? null;
      return {
        post: p,
        own: list.some((i) => i.own),
        subjectImages: list.some((i) => !i.own),
        images_total: list.length,
        images_remaining: remainingOf(list),
        thumbnails: list.slice(0, 4).map((i) => i.file_asset_id),
        best,
        top: candidates.slice(0, 5).map((c) => c.event),
        // 上位の候補の出来事（まとまりの行なら、その日程も）。「候補の出来事」の絞り込みに使う
        topIds: new Set(
          candidates
            .slice(0, 5)
            .flatMap((c) => [c.event.id, c.event.parent_id, ...c.schedules.map((d) => d.event.id)])
            .filter((x): x is string => !!x),
        ),
        answered_at:
          list
            .map((i) => i.answered_at ?? "")
            .sort()
            .at(-1) || null,
      };
    });

    const byTarget = rows.filter(
      (r) => target === "all" || (target === "own" ? r.own : r.subjectImages),
    );
    const kinds = [...new Set(byTarget.map((r) => r.post.channel_kind))]
      .map((k) => ({ kind: k, count: byTarget.filter((r) => r.post.channel_kind === k).length }))
      .sort((a, b) => b.count - a.count || a.kind.localeCompare(b.kind));
    const byKind = byTarget.filter((r) => !kind || r.post.channel_kind === kind);
    const eventCounts = new Map<string, { event: LinkingEvent; count: number }>();
    for (const r of byKind) {
      for (const e of r.top) {
        const cur = eventCounts.get(e.id);
        eventCounts.set(e.id, { event: e, count: (cur?.count ?? 0) + 1 });
      }
    }
    // 出来事の画面から開いたときも同じ条件で絞る（まとまりを選べば日程が候補の記事も、日程を選べばその日程を
    // 含む行が候補の記事も出す）
    const hasEvent = (r: (typeof rows)[number]) => !!event_id && r.topIds.has(event_id);
    const filtered = byKind
      .filter((r) => !event_id || hasEvent(r))
      .filter((r) => !strong || r.best?.strong);
    if (event_id && !eventCounts.has(event_id)) {
      const [requested] = await eventsById(db, [event_id]);
      if (requested) {
        eventCounts.set(event_id, { event: requested, count: byKind.filter(hasEvent).length });
      }
    }
    const published = (r: (typeof rows)[number]) => r.post.published_at ?? "";
    filtered.sort((a, b) => {
      if (tab === "done") return (b.answered_at ?? "").localeCompare(a.answered_at ?? "");
      switch (sort) {
        case "published_asc":
          return published(a).localeCompare(published(b));
        case "strength":
          return (
            (b.best?.score ?? 0) - (a.best?.score ?? 0) || published(b).localeCompare(published(a))
          );
        case "remaining":
          return (
            b.images_remaining - a.images_remaining || published(b).localeCompare(published(a))
          );
        default:
          return published(b).localeCompare(published(a));
      }
    });

    return c.json({
      total: filtered.length,
      counts: { todo: todoIds.length, done: doneIds.length },
      kinds,
      events: [...eventCounts.values()]
        .sort(
          (a, b) =>
            b.count - a.count || (b.event.starts_on ?? "").localeCompare(a.event.starts_on ?? ""),
        )
        .slice(0, 50)
        .map(({ event, count }) => ({ ...event, count })),
      items: filtered.slice(0, LIST_LIMIT).map((r) => ({
        post_id: r.post.id,
        title: r.post.title,
        author_name: r.post.author_name,
        channel_name: r.post.channel_name,
        channel_kind: r.post.channel_kind,
        published_at: r.post.published_at,
        images_total: r.images_total,
        images_remaining: r.images_remaining,
        thumbnails: r.thumbnails,
        best: r.best && { event: r.best.event, strong: r.best.strong, reasons: r.best.reasons },
      })),
    });
  });

  /** 記事の画像と、出来事の候補 */
  app.get("/linking/posts/:id", async (c) => {
    assertWorker(c.get("actor"));
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success) throw new HTTPException(404, { message: "見つかりません" });
    const subject = await archiveSubject(db);
    if (!subject) throw new HTTPException(404, { message: "蓄積対象の人物がいません" });
    const images = await targetImages(db, subject.id, id.data);
    const [post] = await postsOf(db, [id.data]);
    if (!post || images.length === 0) {
      throw new HTTPException(404, { message: "紐付けの対象の画像がありません" });
    }
    const date = post.published_on;
    const events = date
      ? await candidateEvents(
          db,
          subject.id,
          minusMonths(date, LINKING_MONTHS_BEFORE),
          plusDays(date, 1),
        )
      : [];
    const assetIds = images.map((i) => i.asset_id);
    const [people, linked, used] = await Promise.all([
      peopleInImages(db, assetIds, subject.id),
      eventImages(
        db,
        events.map((e) => e.id),
      ),
      imageEvents(db, assetIds),
    ]);
    const open = images.filter((i) => !answered(i));
    const candidates = scoreCandidates(
      {
        post,
        images: open.length > 0 ? open : images,
        people,
        linked,
        used: new Set([...used.values()].flat().map((e) => e.id)),
      },
      events,
    );
    // 付いている出来事は、候補の上限を超えても出す（外せるように）
    const shown = candidates.slice(0, CANDIDATE_LIMIT);
    for (const c2 of candidates.slice(CANDIDATE_LIMIT)) if (c2.used_in_post) shown.push(c2);
    const covers = await coverImages(
      db,
      shown.map((c2) => ({
        id: c2.event.id,
        related: [
          ...c2.schedules.map((d) => d.event.id),
          ...(c2.event.parent_id ? [c2.event.parent_id] : []),
        ],
      })),
      subject.id,
      post.id,
    );
    const text = post.text ?? "";
    return c.json({
      post: {
        id: post.id,
        title: post.title,
        url: post.url,
        published_at: post.published_at,
        channel_name: post.channel_name,
        channel_kind: post.channel_kind,
        author_name: post.author_name,
        text: text.length > 4000 ? `${text.slice(0, 4000)}…` : text,
      },
      images: images.map((i) => ({
        asset_id: i.asset_id,
        file_asset_id: i.file_asset_id,
        own: i.own,
        events: used.get(i.asset_id) ?? [],
        decision: i.decision,
      })),
      candidates: shown.map((c2) => ({
        ...c2,
        cover_file_asset_id: covers.get(c2.event.id) ?? null,
      })),
      months_before: LINKING_MONTHS_BEFORE,
    });
  });

  /** 画像を出来事に付ける（同じ中身の画像にも付ける。「関係ない」の判断は外す） */
  app.post("/linking/link", async (c) => {
    assertWorker(c.get("actor"));
    const body = await parse(c.req.raw, linkBody);
    const userId = userIdOf(c.get("actor"));
    const linked = await inTransaction(db, userId, async (trx) => {
      const event = await trx
        .selectFrom("events")
        .select(["id", "title"])
        .where("id", "=", body.event_id)
        .executeTakeFirst();
      if (!event) throw new HTTPException(404, { message: "出来事が見つかりません" });
      const assets = await withSameContent(trx, body.asset_ids);
      const now = new Date();
      for (const a of assets) {
        await trx
          .insertInto("links")
          .values({
            from_type: "asset",
            from_id: a.id,
            to_type: "event",
            to_id: event.id,
            role: "about",
            origin: originOfWork(),
            confidence: 1,
            review_state: "accepted",
            created_by: userId,
            reviewed_by: userId,
            reviewed_at: now,
            classification: a.classification,
          })
          .onConflict((oc) =>
            oc.columns(["from_type", "from_id", "to_type", "to_id", "role"]).doUpdateSet({
              review_state: "accepted",
              origin: originOfWork(),
              confidence: 1,
              reviewed_by: userId,
              reviewed_at: now,
            }),
          )
          .execute();
      }
      await trx
        .deleteFrom("coverage_candidates")
        .where("kind", "=", "orphan_asset")
        .where(
          "asset_id",
          "in",
          assets.map((a) => a.id),
        )
        .where("state", "=", "out_of_scope")
        .execute();
      if (body.created) {
        for (const a of assets.filter((x) => x.selected)) {
          await trx
            .insertInto("coverage_candidates")
            .values({
              kind: "orphan_asset",
              fingerprint: `orphan_asset:${a.id}`,
              asset_id: a.id,
              summary: "出来事の付いていない画像から、出来事を作った",
              state: "event_created",
              event_id: event.id,
              decided_by: userId,
              decided_at: now,
            })
            .onConflict((oc) =>
              oc.column("fingerprint").doUpdateSet({
                state: "event_created",
                event_id: event.id,
                decided_by: userId,
                decided_at: now,
              }),
            )
            .execute();
        }
      }
      return assets.length;
    });
    return c.json({ ok: true, linked }, 201);
  });

  /** 画像から出来事への紐付けを外す（同じ中身の画像からも外す） */
  app.post("/linking/unlink", async (c) => {
    assertWorker(c.get("actor"));
    const body = await parse(c.req.raw, unlinkBody);
    const userId = userIdOf(c.get("actor"));
    await inTransaction(db, userId, async (trx) => {
      const assets = await withSameContent(trx, [body.asset_id]);
      const ids = assets.map((a) => a.id);
      await trx
        .deleteFrom("links")
        .where("from_type", "=", "asset")
        .where("from_id", "in", ids)
        .where("to_type", "=", "event")
        .where("to_id", "=", body.event_id)
        .where("role", "=", "about")
        .execute();
      await trx
        .deleteFrom("coverage_candidates")
        .where("kind", "=", "orphan_asset")
        .where("asset_id", "in", ids)
        .where("event_id", "=", body.event_id)
        .execute();
    });
    return c.json({ ok: true });
  });

  /** 画像を「関係ない」にする（同じ中身の、出来事の付いていない画像も） */
  app.post("/linking/unrelated", async (c) => {
    assertWorker(c.get("actor"));
    const body = await parse(c.req.raw, unrelatedBody);
    const userId = userIdOf(c.get("actor"));
    await inTransaction(db, userId, async (trx) => {
      const assets = await withSameContent(trx, body.asset_ids);
      const withEvents = new Set(
        (
          await trx
            .selectFrom("links")
            .select("from_id")
            .where("from_type", "=", "asset")
            .where(
              "from_id",
              "in",
              assets.map((a) => a.id),
            )
            .where("to_type", "in", ["event", "event_item"])
            .where("review_state", "=", "accepted")
            .execute()
        ).map((r) => r.from_id),
      );
      if (assets.some((a) => a.selected && withEvents.has(a.id))) {
        throw new HTTPException(409, {
          message: "出来事が付いている画像は「関係ない」にできません。先に出来事を外してください",
        });
      }
      const now = new Date();
      for (const a of assets.filter((x) => !withEvents.has(x.id))) {
        await trx
          .insertInto("coverage_candidates")
          .values({
            kind: "orphan_asset",
            fingerprint: `orphan_asset:${a.id}`,
            asset_id: a.id,
            summary: "出来事と関係ない画像",
            state: "out_of_scope",
            decided_by: userId,
            decided_at: now,
          })
          .onConflict((oc) =>
            oc.column("fingerprint").doUpdateSet({
              state: "out_of_scope",
              event_id: null,
              decided_by: userId,
              decided_at: now,
            }),
          )
          .execute();
      }
    });
    return c.json({ ok: true });
  });

  /** 「関係ない」の判断を取り消す（同じ中身の画像の判断も） */
  app.post("/linking/undo", async (c) => {
    assertWorker(c.get("actor"));
    const body = await parse(c.req.raw, undoBody);
    const userId = userIdOf(c.get("actor"));
    await inTransaction(db, userId, async (trx) => {
      const assets = await withSameContent(trx, [body.asset_id]);
      await trx
        .deleteFrom("coverage_candidates")
        .where("kind", "=", "orphan_asset")
        .where(
          "asset_id",
          "in",
          assets.map((a) => a.id),
        )
        .where("state", "=", "out_of_scope")
        .execute();
    });
    return c.json({ ok: true });
  });
}
