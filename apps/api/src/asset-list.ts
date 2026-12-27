// 素材の一覧（素材の画面。Issue #221）
//
// 保存した画像・動画・音声・原文（HTML）を、種類・情報源・写っている人・撮影した人・シリーズ・出来事・年月で絞り、
// 投稿の日付の順（既定は新しい順）か保存した順に並べる。全部の件数も返す。
// - 記録だけの素材（同じファイルの重複。file_policy = reference_only）と本文（text）は出さない
// - 出来事で絞るときは、日程（parent_id がその出来事）に紐付いたものも含める。投稿ごとの紐付けなら投稿の素材を
//   すべて、素材だけの紐付けならその素材だけ（出来事の画面と同じ。決定記録 0092）
// - 年月は投稿の日付（JST の暦日。posts.published_on）。年だけの日付は、月で絞ると出さない
// - 素材の記録はログインした利用者の全員が読めるので、一覧も同じ範囲（閲覧者を含む）に返す

import type { Database } from "@aletheia/db/client";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { type RawBuilder, sql } from "kysely";
import { z } from "zod";
import type { AuthEnv } from "./auth.ts";

export const ASSET_MEDIA = ["image", "video", "audio", "webpage", "all"] as const;
export const ASSET_SORTS = ["published_desc", "published_asc", "saved_desc"] as const;

const listQuery = z
  .object({
    type: z.enum(ASSET_MEDIA).default("image"),
    channel: z.uuid().optional(),
    person: z.uuid().optional(),
    photographer: z.uuid().optional(),
    series: z.uuid().optional(),
    event: z.uuid().optional(),
    year: z.coerce.number().int().min(1900).max(2200).optional(),
    month: z.coerce.number().int().min(1).max(12).optional(),
    sort: z.enum(ASSET_SORTS).default("published_desc"),
    offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
    limit: z.coerce.number().int().min(1).max(120).default(60),
  })
  .refine((q) => q.month === undefined || q.year !== undefined, {
    message: "月は年と一緒に指定してください",
  });

type ListQuery = z.infer<typeof listQuery>;

const optionsQuery = z.object({ type: z.enum(ASSET_MEDIA).default("image") });

/** 種類の条件（all は本文以外のすべて） */
function mediaCondition(type: ListQuery["type"]): RawBuilder<unknown> {
  return type === "all" ? sql`a.media_type <> 'text'` : sql`a.media_type = ${type}`;
}

/** 素材からの紐付け（写っている人・撮影した人・シリーズ）があるか */
function assetLink(role: string, to: string): RawBuilder<unknown> {
  return sql`a.id in (
    select l.from_id from public.links l
    where l.from_type = 'asset' and l.to_type = 'entity' and l.to_id = ${to}
      and l.role = ${role} and l.review_state = 'accepted'
  )`;
}

/** 出来事と、その日程（parent_id がその出来事）に紐付いた投稿・素材か */
function eventLink(eventId: string): RawBuilder<unknown> {
  const family = sql`select e.id from public.events e where e.id = ${eventId} or e.parent_id = ${eventId}`;
  return sql`(
    p.id in (
      select l.from_id from public.links l
      where l.from_type = 'post' and l.to_type = 'event' and l.review_state = 'accepted'
        and l.to_id in (${family})
    )
    or a.id in (
      select l.from_id from public.links l
      where l.from_type = 'asset' and l.to_type = 'event' and l.review_state = 'accepted'
        and l.to_id in (${family})
    )
  )`;
}

/** 年月の範囲（JST の暦日。終わりは含まない） */
function monthRange(year: number, month: number | undefined): { from: string; to: string } {
  const pad = (n: number) => String(n).padStart(2, "0");
  if (month === undefined) return { from: `${year}-01-01`, to: `${year + 1}-01-01` };
  const next = month === 12 ? { y: year + 1, m: 1 } : { y: year, m: month + 1 };
  return { from: `${year}-${pad(month)}-01`, to: `${next.y}-${pad(next.m)}-01` };
}

/** 絞り込みの条件（where に and でつなぐ） */
function conditions(q: ListQuery): RawBuilder<unknown> {
  const parts: RawBuilder<unknown>[] = [
    sql`a.file_policy <> 'reference_only'`,
    mediaCondition(q.type),
  ];
  if (q.channel) parts.push(sql`p.channel_id = ${q.channel}`);
  if (q.person) parts.push(assetLink("appears", q.person));
  if (q.photographer) parts.push(assetLink("photographer", q.photographer));
  if (q.series) parts.push(assetLink("series", q.series));
  if (q.event) parts.push(eventLink(q.event));
  if (q.year !== undefined) {
    const range = monthRange(q.year, q.month);
    parts.push(sql`p.published_on >= ${range.from}::date and p.published_on < ${range.to}::date`);
    // 年だけの日付（1 月 1 日として持つ）は、月で絞ると出さない
    if (q.month !== undefined) {
      parts.push(sql`(p.published_at is not null or p.published_date_precision <> 'year')`);
    }
  }
  return sql.join(parts, sql` and `);
}

/** 並べ方。投稿の日付の順では、同じ投稿の素材は投稿の中の順に並べる */
function orderBy(sort: ListQuery["sort"]): RawBuilder<unknown> {
  switch (sort) {
    case "published_asc":
      return sql`p.published_on asc nulls last, p.published_at asc nulls last, p.id,
        a.position nulls last, a.created_at, a.id`;
    case "saved_desc":
      return sql`a.created_at desc, a.id`;
    default:
      return sql`p.published_on desc nulls last, p.published_at desc nulls last, p.id,
        a.position nulls last, a.created_at, a.id`;
  }
}

export interface AssetListItem {
  id: string;
  media_type: string;
  title: string | null;
  /** 元のページの画像の URL（画像のとき。保存した画像を読めなかったときの代わり） */
  source_url: string | null;
  duration_ms: number | null;
  saved_at: string;
  post_id: string;
  post_title: string | null;
  page_url: string | null;
  published_at: string | null;
  published_date: string | null;
  published_date_precision: string | null;
  channel_name: string;
  /** 保存した原本（無ければ null） */
  original: { provider: string; storage_key: string; byte_size: number | null } | null;
  has_poster: boolean;
}

export function registerAssetListRoutes(app: Hono<AuthEnv>, db: Database): void {
  /** 素材の一覧と、条件に合う全部の件数 */
  app.get("/assets", async (c) => {
    const parsed = listQuery.safeParse(c.req.query());
    if (!parsed.success) throw new HTTPException(400, { message: "条件が正しくありません" });
    const q = parsed.data;
    const where = conditions(q);
    const [page, count] = await Promise.all([
      sql<AssetListItem>`
        select a.id, a.media_type, a.title,
          case when a.media_type = 'image' then a.attributes ->> 'source_url' end as source_url,
          a.duration_ms, a.created_at as saved_at,
          p.id as post_id, public.display_title(p) as post_title, p.url as page_url,
          p.published_at, p.published_date, p.published_date_precision,
          ch.name as channel_name,
          (select json_build_object('provider', f.provider, 'storage_key', f.storage_key,
                                    'byte_size', f.byte_size)
             from public.asset_files f where f.asset_id = a.id and f.variant = 'original'
             limit 1) as original,
          exists (
            select 1 from public.asset_files f where f.asset_id = a.id and f.variant = 'preview'
          ) as has_poster
        from public.assets a
        join public.posts p on p.id = a.post_id
        join public.channels ch on ch.id = p.channel_id
        where ${where}
        order by ${orderBy(q.sort)}
        offset ${q.offset} limit ${q.limit}
      `.execute(db),
      sql<{ total: string }>`
        select count(*) as total
        from public.assets a
        join public.posts p on p.id = a.post_id
        where ${where}
      `.execute(db),
    ]);
    return c.json({ items: page.rows, total: Number(count.rows[0]?.total ?? 0) });
  });

  /**
   * 絞り込みの選択肢: 撮影した人（その種類の素材に撮影した人として紐付いている人）と、素材のある年・月
   * （投稿の日付。年だけの日付は年にだけ数える）
   */
  app.get("/assets/options", async (c) => {
    const parsed = optionsQuery.safeParse(c.req.query());
    if (!parsed.success) throw new HTTPException(400, { message: "条件が正しくありません" });
    const media = mediaCondition(parsed.data.type);
    const [photographers, months] = await Promise.all([
      sql<{ id: string; name: string }>`
        select e.id, e.canonical_name as name
        from public.entities e
        where e.merged_into is null and exists (
          select 1 from public.links l
          join public.assets a on a.id = l.from_id
          where l.from_type = 'asset' and l.to_type = 'entity' and l.to_id = e.id
            and l.role = 'photographer' and l.review_state = 'accepted'
            and a.file_policy <> 'reference_only' and ${media}
        )
        order by e.canonical_name
      `.execute(db),
      sql<{ year: number; month: number | null }>`
        select distinct extract(year from p.published_on)::int as year,
          case when p.published_at is not null or p.published_date_precision <> 'year'
            then extract(month from p.published_on)::int end as month
        from public.assets a
        join public.posts p on p.id = a.post_id
        where p.published_on is not null and a.file_policy <> 'reference_only' and ${media}
      `.execute(db),
    ]);
    const years = new Map<number, Set<number>>();
    for (const r of months.rows) {
      const set = years.get(r.year) ?? new Set<number>();
      if (r.month !== null) set.add(r.month);
      years.set(r.year, set);
    }
    return c.json({
      photographers: photographers.rows,
      years: [...years]
        .sort(([a], [b]) => b - a)
        .map(([year, set]) => ({ year, months: [...set].sort((a, b) => a - b) })),
    });
  });
}
