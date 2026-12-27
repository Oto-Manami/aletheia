// 動画の出番と切り抜き（設計書 決定記録 0096・0097）
//
// | メソッド | パス                           | 内容                                                              |
// |----------|--------------------------------|-------------------------------------------------------------------|
// | GET      | /video-scans                   | 調べた動画の一覧と、調べなくてよい動画（ワーカー）                |
// | POST     | /video-scans                   | 動画 1 本を調べた結果を書き込む（ワーカー）                       |
// | GET      | /videos                        | 動画の一覧（?view=todo・finished・excluded・waiting）と件数       |
// | POST     | /videos/review                 | 切り抜き対象外にする・候補に戻す（まとめて）                      |
// | GET      | /videos/:sha256                | 動画 1 本: 場面・出番・切り抜き                                   |
// | GET      | /videos/:sha256/sheets/:n      | 場面の小さい画像を並べた画像                                      |
// | POST     | /videos/:sha256/decide         | 出番を決める（残す・見送る・本人ではない）・自分で選んで残す      |
// | POST     | /video-appearances/:id/undo    | 出番の判断を取り消す（その出番から残した切り抜きも消す）          |
// | GET      | /video-clips                   | 残した切り抜き（新しい順）                                        |
// | POST     | /video-clips/:id               | 切り抜きの範囲・何の場面かを直す                                  |
// | POST     | /video-clips/:id/remove        | 切り抜きを消す                                                    |
//
// /video-scans はワーカー（API の鍵）と運営者、ほかは作業者・運営者が使う。
//
// - 動画はファイルの中身（SHA-256）で指す。時刻は動画の始まりからのミリ秒
// - 調べ直すと、確かめていない出番だけを新しい結果に置き換える。人が決めた出番と残した切り抜きは変えず、
//   決めた出番と半分以上重なる出番は書かない
// - 切り抜き対象外: 人が決めたものと、短い動画（規則）。人が決めた方を優先する

import { randomUUID } from "node:crypto";
import type { Database } from "@aletheia/db/client";
import { type FileStore, type FolderPath, THUMBNAILS } from "@aletheia/storage";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { type RawBuilder, sql } from "kysely";
import { z } from "zod";
import { type AuthEnv, assertAdmin, assertWorker } from "./auth.ts";
import { inTransaction, userIdOf } from "./events.ts";
import { compactName, personsByName } from "./faces.ts";

/** これより短い動画は、人が決めなければ切り抜き対象外（決定記録 0097） */
export const SHORT_VIDEO_MS = 3 * 60 * 1000;
/** 決めた出番とこれ以上重なる（新しい出番の長さに対する割合）なら、同じ出番とみなす */
const SAME_APPEARANCE = 0.5;
/** 切り抜きの短さの下限 */
const MIN_CLIP_MS = 500;
/** 動画の長さの誤差として許す長さ */
const END_SLACK_MS = 1000;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/, "sha256 は 16 進 64 桁です");
const ms = z.number().int().min(0).max(2_000_000_000);
const score = z.number().min(-1).max(1);
const label = z.string().trim().min(1).max(200);
const span = z.object({ start_ms: ms, end_ms: ms }).refine((v) => v.end_ms > v.start_ms, {
  message: "終わりは始まりより後にしてください",
});

const scanBody = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("failed"),
    sha256,
    algorithm: z.string().trim().min(1).max(100),
    error: z.string().trim().min(1).max(2000),
  }),
  z.object({
    state: z.literal("done"),
    sha256,
    algorithm: z.string().trim().min(1).max(100),
    model: z.string().trim().min(1).max(200),
    duration_ms: ms.min(1),
    width: z.number().int().positive().max(100_000).optional(),
    height: z.number().int().positive().max(100_000).optional(),
    elapsed_ms: ms.optional(),
    /** 映っている人の候補。場面の people はこの並びの番号で指す */
    people: z.array(z.object({ label, presence_ms: ms })).max(200),
    scenes: z
      .array(
        z.object({
          start_ms: ms,
          end_ms: ms,
          people: z.array(z.tuple([z.number().int().min(0), score])).max(50),
        }),
      )
      .max(20_000),
    chapters: z.array(span).max(2000),
    /** 本人の出番 */
    appearances: z
      .array(
        z
          .object({
            label,
            start_ms: ms,
            end_ms: ms,
            presence_ms: ms,
            score,
            closeup: z.boolean(),
            key_ms: ms.optional(),
            key_box: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
          })
          .refine((v) => v.end_ms > v.start_ms, { message: "出番の終わりは始まりより後です" }),
      )
      .max(5000),
    /** 場面の小さい画像を、時刻の順に左上から並べた画像 */
    sheets: z
      .array(
        z.object({
          columns: z.number().int().min(1).max(100),
          count: z.number().int().min(1).max(1000),
          tile_width: z.number().int().min(1).max(1000),
          tile_height: z.number().int().min(1).max(1000),
          content_type: z.enum(["image/jpeg", "image/webp"]),
          image: z.base64(),
        }),
      )
      .max(200),
  }),
]);

const memo = z
  .string()
  .trim()
  .max(500)
  .transform((v) => (v === "" ? null : v));

const decideBody = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("keep"),
    /** 省くと、自分で選んだ範囲（出番に紐付かない） */
    appearance_id: z.uuid().optional(),
    start_ms: ms,
    end_ms: ms,
    memo: memo.optional(),
    /** 同じ出番から、続けてもう 1 本残す（出番は確かめていないまま） */
    more: z.boolean().optional(),
  }),
  z.object({ action: z.enum(["dismiss", "reject"]), appearance_id: z.uuid() }),
]);

const reviewBody = z.object({
  sha256s: z.array(sha256).min(1).max(500),
  decision: z.enum(["needed", "not_needed"]),
});

const clipBody = z.object({ start_ms: ms, end_ms: ms, memo: memo.optional() });

const VIEWS = ["todo", "finished", "excluded", "waiting"] as const;
type VideoView = (typeof VIEWS)[number];

const listQuery = z.object({
  view: z.enum(VIEWS).default("todo"),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

interface StoredSheet {
  provider: string;
  storage_key: string;
  content_type: string;
  columns: number;
  count: number;
  tile_width: number;
  tile_height: number;
}

interface StoredScene {
  s: number;
  e: number;
  p: [number, number][];
}

function badRequest(message: string): never {
  throw new HTTPException(400, { message });
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) badRequest(result.error.issues[0]?.message ?? "形が正しくありません");
  return result.data;
}

function shaParam(value: string): string {
  if (!sha256.safeParse(value).success) throw new HTTPException(404, { message: "見つかりません" });
  return value;
}

function idParam(value: string): string {
  if (!z.uuid().safeParse(value).success) {
    throw new HTTPException(404, { message: "見つかりません" });
  }
  return value;
}

/**
 * 保存されている動画（中身ごとに 1 行。同じ中身の素材が複数あれば、先に入った方）に、調べた結果・人の判断・
 * 出番と切り抜きの数と、一覧のどこに出すか（view）を添える
 */
const videoRows = sql`
  select v.*,
    s.state as scan_state, s.error as scan_error, s.scanned_at,
    coalesce(s.duration_ms, v.asset_duration_ms) as duration_ms,
    r.decision, r.reviewed_at, r.reviewed_by,
    coalesce(ap.total, 0) as appearances, coalesce(ap.pending, 0) as pending,
    coalesce(ap.presence_ms, 0) as presence_ms,
    coalesce(cl.n, 0) as clips,
    case
      when r.decision = 'not_needed' then 'excluded'
      when r.decision is null and coalesce(s.duration_ms, v.asset_duration_ms) < ${SHORT_VIDEO_MS}
        then 'excluded'
      when s.state is distinct from 'done' then 'waiting'
      -- 出番をすべて決めた。出番の無い動画は、自分で選んで残したら済み
      when coalesce(ap.pending, 0) = 0 and (coalesce(ap.total, 0) > 0 or coalesce(cl.n, 0) > 0)
        then 'finished'
      else 'todo'
    end as view
  from (
    select distinct on (a.sha256) a.sha256, a.id as asset_id, a.post_id,
      a.duration_ms as asset_duration_ms, a.created_at,
      coalesce(a.title, public.display_title(p), a.original_filename) as title,
      p.published_on, ch.name as channel_name
    from public.assets a
    left join public.posts p on p.id = a.post_id
    left join public.channels ch on ch.id = p.channel_id
    where a.media_type = 'video' and a.file_policy = 'stored' and a.status = 'organized'
      and a.sha256 is not null
    order by a.sha256, a.created_at, a.id
  ) v
  left join public.video_scans s on s.video_sha256 = v.sha256
  left join public.video_reviews r on r.video_sha256 = v.sha256
  left join lateral (
    select count(*) as total, count(*) filter (where x.state = 'pending') as pending,
      sum(x.presence_ms) filter (where x.state <> 'rejected') as presence_ms
    from public.video_appearances x where x.video_sha256 = v.sha256
  ) ap on true
  left join lateral (
    select count(*) as n from public.video_clips y where y.video_sha256 = v.sha256
  ) cl on true
`;

interface VideoRow {
  sha256: string;
  asset_id: string;
  post_id: string | null;
  title: string | null;
  published_on: string | null;
  channel_name: string | null;
  created_at: string;
  scan_state: string | null;
  scan_error: string | null;
  scanned_at: string | null;
  duration_ms: number | null;
  decision: string | null;
  reviewed_at: string | null;
  reviewed_by_name?: string | null;
  appearances: string;
  pending: string;
  presence_ms: string;
  clips: string;
  view: VideoView;
}

const reviewerName = (column: RawBuilder<unknown>) => sql<string | null>`(
  select p.display_name from app.user_profiles p
  join auth.identities i on i.provider = 'discord' and i.provider_id = p.discord_user_id
  where i.user_id = ${column}
  limit 1
)`;

function videoJson(r: VideoRow) {
  return {
    sha256: r.sha256,
    asset_id: r.asset_id,
    post_id: r.post_id,
    title: r.title,
    published_on: r.published_on,
    channel_name: r.channel_name,
    duration_ms: r.duration_ms,
    view: r.view,
    scan: r.scan_state
      ? { state: r.scan_state, error: r.scan_error, scanned_at: r.scanned_at }
      : null,
    appearances: Number(r.appearances),
    pending: Number(r.pending),
    presence_ms: Number(r.presence_ms),
    clips: Number(r.clips),
    // 対象外の理由: 人が決めた（human）か、短いので規則で（rule）
    excluded_by: r.view === "excluded" ? (r.decision === "not_needed" ? "human" : "rule") : null,
    reviewed_at: r.reviewed_at,
    reviewed_by_name: r.reviewed_by_name ?? null,
  };
}

/** 出番を決めていない動画の数（メニューに出す） */
export async function countOpenVideos(db: Database): Promise<number> {
  const { rows } = await sql<{ n: string }>`
    select count(*) as n from (${videoRows}) x where x.view = 'todo'
  `.execute(db);
  return Number(rows[0]?.n ?? 0);
}

/** 出番の区間のうち、決めた出番と重なる割合 */
export function overlapShare(
  a: { start_ms: number; end_ms: number },
  decided: readonly { start_ms: number; end_ms: number }[],
): number {
  const covered = decided.reduce(
    (sum, d) => sum + Math.max(0, Math.min(a.end_ms, d.end_ms) - Math.max(a.start_ms, d.start_ms)),
    0,
  );
  return covered / (a.end_ms - a.start_ms);
}

/** 場面の小さい画像の中で、その時刻の場面がどこにあるか */
function tileAt(scenes: StoredScene[], sheets: StoredSheet[], at: number) {
  if (scenes.length === 0 || sheets.length === 0) return null;
  let index = scenes.findIndex((s) => at >= s.s && at < s.e);
  if (index < 0) index = scenes.length - 1;
  let rest = index;
  for (const [n, sheet] of sheets.entries()) {
    if (rest < sheet.count) return { sheet: n, index: rest, ...sheetJson(sheet) };
    rest -= sheet.count;
  }
  return null;
}

function sheetJson(s: StoredSheet) {
  return {
    columns: s.columns,
    count: s.count,
    tile_width: s.tile_width,
    tile_height: s.tile_height,
  };
}

const SHEET_FOLDER: FolderPath = [THUMBNAILS, "scenes"];

export function registerVideoRoutes(
  app: Hono<AuthEnv>,
  db: Database,
  /** 場面の小さい画像の置き場（縮めた画像と同じ） */
  sheetFiles: FileStore | undefined,
  /** 前の置き場に置いたものを読むとき・消すときに使う、ほかの置き場 */
  otherFiles: readonly (FileStore | undefined)[] = [],
): void {
  const storeOf = (provider: string) =>
    [sheetFiles, ...otherFiles].find((f) => f?.provider === provider);

  /** 場面の小さい画像は作り直せる使い捨てのもの。消せなくても記録に残すだけ */
  const removeSheets = async (sheets: readonly StoredSheet[]) => {
    for (const s of sheets) {
      try {
        await storeOf(s.provider)?.remove(s.storage_key);
      } catch (e) {
        console.error(
          `場面の画像を消せませんでした: ${s.storage_key}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }
  };

  /** 調べた動画と、調べなくてよい動画（人が対象外にして、まだ調べていないもの） */
  app.get("/video-scans", async (c) => {
    assertAdmin(c.get("actor"));
    const scans = await db
      .selectFrom("video_scans")
      .select(["video_sha256 as sha256", "algorithm", "state"])
      .orderBy("video_sha256")
      .execute();
    const skip = await db
      .selectFrom("video_reviews as r")
      .select("r.video_sha256 as sha256")
      .where("r.decision", "=", "not_needed")
      .where((eb) =>
        eb.not(
          eb.exists(
            eb
              .selectFrom("video_scans as s")
              .select("s.id")
              .whereRef("s.video_sha256", "=", "r.video_sha256")
              .where("s.state", "=", "done"),
          ),
        ),
      )
      .orderBy("r.video_sha256")
      .execute();
    return c.json({ items: scans, skip: skip.map((s) => s.sha256) });
  });

  app.post("/video-scans", async (c) => {
    const actor = c.get("actor");
    assertAdmin(actor);
    const body = parse(scanBody, await c.req.json().catch(() => null));
    const known = await db
      .selectFrom("assets")
      .select("id")
      .where("sha256", "=", body.sha256)
      .where("media_type", "=", "video")
      .executeTakeFirst();
    if (!known) throw new HTTPException(404, { message: "その動画の素材がありません" });

    if (body.state === "failed") {
      // 前に調べられた結果があれば、そのまま残す
      await db
        .insertInto("video_scans")
        .values({
          video_sha256: body.sha256,
          state: "failed",
          algorithm: body.algorithm,
          error: body.error,
        })
        .onConflict((oc) =>
          oc
            .column("video_sha256")
            .doUpdateSet({
              algorithm: body.algorithm,
              error: body.error,
              scanned_at: new Date(),
            })
            .where("video_scans.state", "=", "failed"),
        )
        .execute();
      return c.json({ ok: true, appearances: 0, already_decided: 0, unknown_labels: [] });
    }

    const scan = body;
    if (scan.scenes.some((s) => s.people.some(([i]) => i >= scan.people.length))) {
      badRequest("場面の人の番号が、人の一覧にありません");
    }
    if (scan.sheets.length > 0) {
      const tiles = scan.sheets.reduce((n, s) => n + s.count, 0);
      if (tiles !== scan.scenes.length) badRequest("場面の画像の数が、場面の数と違います");
    }
    const persons = await personsByName(db);
    const personOf = (name: string) => persons.get(compactName(name)) ?? null;

    // 画像を先に置き、記録と一緒に差し替える。記録できなかったら、置いたものを片付ける
    const sheets: StoredSheet[] = [];
    let before: StoredSheet[] = [];
    let alreadyDecided = 0;
    let written = 0;
    try {
      if (sheetFiles) {
        const batch = randomUUID().slice(0, 8);
        for (const [n, s] of scan.sheets.entries()) {
          const name = `${scan.sha256}_${batch}_${n}.${s.content_type === "image/webp" ? "webp" : "jpg"}`;
          const bytes = new Uint8Array(Buffer.from(s.image, "base64"));
          const stored = await sheetFiles.put(SHEET_FOLDER, name, bytes, s.content_type);
          sheets.push({
            provider: sheetFiles.provider,
            storage_key: stored.key,
            content_type: s.content_type,
            ...sheetJson(s as unknown as StoredSheet),
          });
        }
      }
      await inTransaction(db, userIdOf(actor), async (trx) => {
        const old = await trx
          .selectFrom("video_scans")
          .select("sheets")
          .where("video_sha256", "=", scan.sha256)
          .forUpdate()
          .executeTakeFirst();
        before = (old?.sheets ?? []) as unknown as StoredSheet[];
        const values = {
          state: "done",
          algorithm: scan.algorithm,
          model: scan.model,
          duration_ms: scan.duration_ms,
          width: scan.width ?? null,
          height: scan.height ?? null,
          scenes: JSON.stringify(
            scan.scenes.map((s) => ({ s: s.start_ms, e: s.end_ms, p: s.people })),
          ),
          people: JSON.stringify(
            scan.people.map((p) => ({
              label: p.label,
              entity_id: personOf(p.label),
              presence_ms: p.presence_ms,
            })),
          ),
          chapters: JSON.stringify(scan.chapters.map((s) => ({ s: s.start_ms, e: s.end_ms }))),
          sheets: JSON.stringify(sheets),
          error: null,
          elapsed_ms: scan.elapsed_ms ?? null,
          scanned_at: new Date(),
        };
        await trx
          .insertInto("video_scans")
          .values({ video_sha256: scan.sha256, ...values })
          .onConflict((oc) => oc.column("video_sha256").doUpdateSet(values))
          .execute();
        await trx
          .deleteFrom("video_appearances")
          .where("video_sha256", "=", scan.sha256)
          .where("state", "=", "pending")
          .execute();
        const decided = await trx
          .selectFrom("video_appearances")
          .select(["start_ms", "end_ms"])
          .where("video_sha256", "=", scan.sha256)
          .execute();
        for (const a of scan.appearances) {
          if (overlapShare(a, decided) >= SAME_APPEARANCE) {
            alreadyDecided++;
            continue;
          }
          await trx
            .insertInto("video_appearances")
            .values({
              video_sha256: scan.sha256,
              entity_id: personOf(a.label),
              label: a.label,
              start_ms: a.start_ms,
              end_ms: a.end_ms,
              presence_ms: a.presence_ms,
              score: Number(a.score.toFixed(3)),
              closeup: a.closeup,
              key_ms: a.key_ms ?? null,
              key_box: a.key_box ? JSON.stringify(a.key_box) : null,
            })
            .execute();
          written++;
        }
      });
    } catch (e) {
      await removeSheets(sheets);
      throw e;
    }
    await removeSheets(before);
    const unknown = [...new Set([...scan.people, ...scan.appearances].map((p) => p.label))]
      .filter((name) => !personOf(name))
      .sort();
    return c.json({
      ok: true,
      appearances: written,
      already_decided: alreadyDecided,
      unknown_labels: unknown,
    });
  });

  app.get("/videos", async (c) => {
    assertWorker(c.get("actor"));
    const q = parse(listQuery, c.req.query());
    const [counts, list] = [
      await sql<{ view: VideoView; n: string }>`
        select x.view, count(*) as n from (${videoRows}) x group by x.view
      `.execute(db),
      await sql<VideoRow>`
        select x.*, ${reviewerName(sql`x.reviewed_by`)} as reviewed_by_name
        from (${videoRows}) x
        where x.view = ${q.view}
        order by x.created_at desc, x.sha256
        limit ${q.limit} offset ${q.offset}
      `.execute(db),
    ];
    const clips = await db
      .selectFrom("video_clips")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .executeTakeFirstOrThrow();
    const count = (view: VideoView) => Number(counts.rows.find((r) => r.view === view)?.n ?? 0);
    const last = await db
      .selectFrom("video_scans")
      .select((eb) => eb.fn.max("scanned_at").as("at"))
      .executeTakeFirst();
    return c.json({
      counts: {
        todo: count("todo"),
        finished: count("finished"),
        excluded: count("excluded"),
        waiting: count("waiting"),
        clips: Number(clips.n),
      },
      last_scanned_at: last?.at ?? null,
      short_video_ms: SHORT_VIDEO_MS,
      items: list.rows.map(videoJson),
    });
  });

  app.post("/videos/review", async (c) => {
    const actor = c.get("actor");
    assertWorker(actor);
    const body = parse(reviewBody, await c.req.json().catch(() => null));
    const userId = userIdOf(actor);
    const shas = [...new Set(body.sha256s)];
    const updated = await inTransaction(db, userId, async (trx) => {
      const known = await trx
        .selectFrom("assets")
        .select("sha256")
        .distinct()
        .where("sha256", "in", shas)
        .where("media_type", "=", "video")
        .execute();
      const now = new Date();
      for (const k of known) {
        const values = { decision: body.decision, reviewed_by: userId, reviewed_at: now };
        await trx
          .insertInto("video_reviews")
          .values({ video_sha256: k.sha256!, ...values })
          .onConflict((oc) => oc.column("video_sha256").doUpdateSet(values))
          .execute();
      }
      return known.length;
    });
    if (updated === 0) throw new HTTPException(404, { message: "見つかりません" });
    return c.json({ ok: true, updated });
  });

  app.get("/videos/:sha256", async (c) => {
    assertWorker(c.get("actor"));
    const sha = shaParam(c.req.param("sha256"));
    const { rows } = await sql<VideoRow>`
      select x.*, ${reviewerName(sql`x.reviewed_by`)} as reviewed_by_name
      from (${videoRows}) x where x.sha256 = ${sha}
    `.execute(db);
    const video = rows[0];
    if (!video) throw new HTTPException(404, { message: "見つかりません" });
    const scan = await db
      .selectFrom("video_scans")
      .selectAll()
      .where("video_sha256", "=", sha)
      .where("state", "=", "done")
      .executeTakeFirst();
    const appearances = await db
      .selectFrom("video_appearances as a")
      .select([
        "a.id",
        "a.entity_id",
        "a.label",
        "a.start_ms",
        "a.end_ms",
        "a.presence_ms",
        "a.score",
        "a.closeup",
        "a.key_ms",
        "a.state",
        "a.reviewed_at",
        reviewerName(sql`a.reviewed_by`).as("reviewed_by_name"),
      ])
      .where("a.video_sha256", "=", sha)
      .orderBy("a.start_ms")
      .orderBy("a.id")
      .execute();
    const clips = await db
      .selectFrom("video_clips as k")
      .select([
        "k.id",
        "k.appearance_id",
        "k.start_ms",
        "k.end_ms",
        "k.memo",
        "k.created_at",
        reviewerName(sql`k.created_by`).as("created_by_name"),
      ])
      .where("k.video_sha256", "=", sha)
      .orderBy("k.start_ms")
      .orderBy("k.id")
      .execute();
    // 次に決める動画（一覧と同じ順で、この動画の次。最後なら先頭に戻る）
    const next = await sql<{ sha256: string }>`
      select x.sha256 from (${videoRows}) x
      where x.view = 'todo' and x.sha256 <> ${sha}
      order by (x.created_at, x.sha256) < (${video.created_at}::timestamptz, ${sha}) desc,
        x.created_at desc, x.sha256
      limit 1
    `.execute(db);
    const people = (scan?.people ?? []) as unknown as {
      label: string;
      entity_id: string | null;
      presence_ms: number;
    }[];
    const scenes = (scan?.scenes ?? []) as unknown as StoredScene[];
    const chapters = (scan?.chapters ?? []) as unknown as { s: number; e: number }[];
    const sheets = (scan?.sheets ?? []) as unknown as StoredSheet[];
    return c.json({
      ...videoJson(video),
      people,
      scenes: scenes.map((s) => ({ start_ms: s.s, end_ms: s.e, people: s.p })),
      chapters: chapters.map((s) => ({ start_ms: s.s, end_ms: s.e })),
      sheets: sheets.map(sheetJson),
      sheets_version: scan?.scanned_at ?? null,
      appearances_list: appearances.map((a) => ({ ...a, score: Number(a.score) })),
      clips_list: clips,
      next_todo: next.rows[0]?.sha256 ?? null,
    });
  });

  app.get("/videos/:sha256/sheets/:n", async (c) => {
    assertWorker(c.get("actor"));
    const sha = shaParam(c.req.param("sha256"));
    const n = Number(c.req.param("n"));
    const scan = await db
      .selectFrom("video_scans")
      .select("sheets")
      .where("video_sha256", "=", sha)
      .executeTakeFirst();
    const sheet = ((scan?.sheets ?? []) as unknown as StoredSheet[])[n];
    const store = sheet ? storeOf(sheet.provider) : undefined;
    if (!sheet || !store) throw new HTTPException(404, { message: "見つかりません" });
    let bytes: Uint8Array;
    try {
      bytes = await store.get(sheet.storage_key);
    } catch {
      throw new HTTPException(404, { message: "場面の画像を読めません" });
    }
    return new Response(bytes, {
      headers: {
        "content-type": sheet.content_type,
        "content-length": String(bytes.byteLength),
        "cache-control": "private, max-age=86400",
        "x-content-type-options": "nosniff",
      },
    });
  });

  /** 切り抜きの範囲が、動画の中に収まっているか */
  const checkSpan = async (trx: Database, sha: string, start: number, end: number) => {
    if (end - start < MIN_CLIP_MS) badRequest("切り抜く範囲が短すぎます");
    const scan = await trx
      .selectFrom("video_scans")
      .select("duration_ms")
      .where("video_sha256", "=", sha)
      .executeTakeFirst();
    if (scan?.duration_ms && end > scan.duration_ms + END_SLACK_MS) {
      badRequest("切り抜く範囲が、動画の終わりを過ぎています");
    }
  };

  app.post("/videos/:sha256/decide", async (c) => {
    const actor = c.get("actor");
    assertWorker(actor);
    const sha = shaParam(c.req.param("sha256"));
    const body = parse(decideBody, await c.req.json().catch(() => null));
    const userId = userIdOf(actor);
    const clipId = await inTransaction(db, userId, async (trx) => {
      const appearanceId = body.appearance_id;
      if (appearanceId) {
        const appearance = await trx
          .selectFrom("video_appearances")
          .select(["id", "state"])
          .where("id", "=", appearanceId)
          .where("video_sha256", "=", sha)
          .forUpdate()
          .executeTakeFirst();
        if (!appearance) throw new HTTPException(404, { message: "見つかりません" });
        if (appearance.state !== "pending") {
          throw new HTTPException(409, { message: "この出番は、もう決めてあります" });
        }
      }
      let made: string | null = null;
      if (body.action === "keep") {
        const known = await trx
          .selectFrom("assets")
          .select("id")
          .where("sha256", "=", sha)
          .where("media_type", "=", "video")
          .executeTakeFirst();
        if (!known) throw new HTTPException(404, { message: "見つかりません" });
        await checkSpan(trx, sha, body.start_ms, body.end_ms);
        const row = await trx
          .insertInto("video_clips")
          .values({
            video_sha256: sha,
            appearance_id: appearanceId ?? null,
            start_ms: body.start_ms,
            end_ms: body.end_ms,
            memo: body.memo ?? null,
            created_by: userId,
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        made = row.id;
        if (body.more) return made;
      }
      if (appearanceId) {
        let state = { keep: "kept", dismiss: "dismissed", reject: "rejected" }[body.action];
        if (body.action !== "keep") {
          const kept = await trx
            .selectFrom("video_clips")
            .select("id")
            .where("appearance_id", "=", appearanceId)
            .executeTakeFirst();
          if (kept && body.action === "reject") {
            throw new HTTPException(409, {
              message: "この出番から残した切り抜きがあります。先に切り抜きを消してください",
            });
          }
          // 前に残した分があれば、残りを見送っても「残した」出番
          if (kept) state = "kept";
        }
        await trx
          .updateTable("video_appearances")
          .set({ state, reviewed_by: userId, reviewed_at: new Date() })
          .where("id", "=", appearanceId)
          .execute();
      }
      return made;
    });
    return c.json({ ok: true, clip_id: clipId });
  });

  app.post("/video-appearances/:id/undo", async (c) => {
    const actor = c.get("actor");
    assertWorker(actor);
    const id = idParam(c.req.param("id"));
    await inTransaction(db, userIdOf(actor), async (trx) => {
      const row = await trx
        .updateTable("video_appearances")
        .set({ state: "pending", reviewed_by: null, reviewed_at: null })
        .where("id", "=", id)
        .where("state", "<>", "pending")
        .returning("id")
        .executeTakeFirst();
      if (!row) throw new HTTPException(404, { message: "決めてある出番が見つかりません" });
      await trx.deleteFrom("video_clips").where("appearance_id", "=", id).execute();
    });
    return c.json({ ok: true });
  });

  app.get("/video-clips", async (c) => {
    assertWorker(c.get("actor"));
    const q = parse(listQuery.omit({ view: true }), c.req.query());
    const { rows } = await sql<{
      id: string;
      video_sha256: string;
      start_ms: number;
      end_ms: number;
      memo: string | null;
      created_at: string;
      created_by_name: string | null;
      key_ms: number | null;
      scenes: StoredScene[] | null;
      sheets: StoredSheet[] | null;
      scanned_at: string | null;
      asset_id: string | null;
      post_id: string | null;
      title: string | null;
      published_on: string | null;
      channel_name: string | null;
    }>`
      select k.id, k.video_sha256, k.start_ms, k.end_ms, k.memo, k.created_at,
        ${reviewerName(sql`k.created_by`)} as created_by_name,
        ap.key_ms, s.scenes, s.sheets, s.scanned_at,
        v.asset_id, v.post_id, v.title, v.published_on, v.channel_name
      from public.video_clips k
      left join public.video_appearances ap on ap.id = k.appearance_id
      left join public.video_scans s on s.video_sha256 = k.video_sha256
      left join lateral (
        select a.id as asset_id, a.post_id, p.published_on, ch.name as channel_name,
          coalesce(a.title, public.display_title(p), a.original_filename) as title
        from public.assets a
        left join public.posts p on p.id = a.post_id
        left join public.channels ch on ch.id = p.channel_id
        where a.sha256 = k.video_sha256 and a.media_type = 'video' and a.file_policy = 'stored'
        order by a.created_at, a.id
        limit 1
      ) v on true
      order by k.created_at desc, k.id
      limit ${q.limit} offset ${q.offset}
    `.execute(db);
    const total = await db
      .selectFrom("video_clips")
      .select((eb) => eb.fn.countAll<string>().as("n"))
      .executeTakeFirstOrThrow();
    return c.json({
      total: Number(total.n),
      items: rows.map((r) => {
        // 代表のコマが範囲の中にあればその場面、無ければ真ん中の場面の画像
        const inside = r.key_ms !== null && r.key_ms >= r.start_ms && r.key_ms < r.end_ms;
        const at = inside ? r.key_ms! : Math.floor((r.start_ms + r.end_ms) / 2);
        return {
          id: r.id,
          sha256: r.video_sha256,
          asset_id: r.asset_id,
          post_id: r.post_id,
          title: r.title,
          published_on: r.published_on,
          channel_name: r.channel_name,
          start_ms: r.start_ms,
          end_ms: r.end_ms,
          memo: r.memo,
          created_at: r.created_at,
          created_by_name: r.created_by_name,
          tile: tileAt(r.scenes ?? [], r.sheets ?? [], at),
          sheets_version: r.scanned_at,
        };
      }),
    });
  });

  app.post("/video-clips/:id", async (c) => {
    const actor = c.get("actor");
    assertWorker(actor);
    const id = idParam(c.req.param("id"));
    const body = parse(clipBody, await c.req.json().catch(() => null));
    await inTransaction(db, userIdOf(actor), async (trx) => {
      const clip = await trx
        .selectFrom("video_clips")
        .select("video_sha256")
        .where("id", "=", id)
        .forUpdate()
        .executeTakeFirst();
      if (!clip) throw new HTTPException(404, { message: "見つかりません" });
      await checkSpan(trx, clip.video_sha256, body.start_ms, body.end_ms);
      await trx
        .updateTable("video_clips")
        .set({
          start_ms: body.start_ms,
          end_ms: body.end_ms,
          ...(body.memo !== undefined ? { memo: body.memo } : {}),
        })
        .where("id", "=", id)
        .execute();
    });
    return c.json({ ok: true });
  });

  app.post("/video-clips/:id/remove", async (c) => {
    const actor = c.get("actor");
    assertWorker(actor);
    const id = idParam(c.req.param("id"));
    await inTransaction(db, userIdOf(actor), async (trx) => {
      const clip = await trx
        .deleteFrom("video_clips")
        .where("id", "=", id)
        .returning("appearance_id")
        .executeTakeFirst();
      if (!clip) throw new HTTPException(404, { message: "見つかりません" });
      if (!clip.appearance_id) return;
      const rest = await trx
        .selectFrom("video_clips")
        .select("id")
        .where("appearance_id", "=", clip.appearance_id)
        .executeTakeFirst();
      // その出番から残したものが無くなったら、まだ決めていない出番に戻す
      if (!rest) {
        await trx
          .updateTable("video_appearances")
          .set({ state: "pending", reviewed_by: null, reviewed_at: null })
          .where("id", "=", clip.appearance_id)
          .where("state", "=", "kept")
          .execute();
      }
    });
    return c.json({ ok: true });
  });
}
