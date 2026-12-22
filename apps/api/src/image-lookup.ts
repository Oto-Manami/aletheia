// 画像を渡して探す（逆引き 段階 1。設計書 ユースケース UC-15・決定記録 0069。Issue #226）
//
// | メソッド | パス           | 内容                                                       |
// |----------|----------------|------------------------------------------------------------|
// | POST     | /images/lookup | 渡した画像に見た目が似た、保存済みの画像（近い順）         |
//
// - 渡した画像の見た目のハッシュを計算し、似た画像の判定と同じ距離までの画像を近い順に返す
// - 渡した画像は保存しない（計算したら捨てる）。探したことも記録しない
// - 中身を変えないので、閲覧者も使える（POST だが、書き込みの確かめの例外。素材の記録と同じ範囲）
// - 返すのは素材の ID・違うビットの数と、投稿の題名・日時・情報源の名前、紐付いた出来事だけ
//   （画像は縮めた画像の API で読む）

import type { Database } from "@aletheia/db/client";
import { similarStoredImages } from "@aletheia/intake";
import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { sql } from "kysely";
import type { AuthEnv } from "./auth.ts";
import { imageHash } from "./image-hash.ts";

/** 渡せる画像の大きさの上限 */
export const LOOKUP_MAX_BYTES = 30 * 1024 * 1024;
/** 返す数の上限 */
const LOOKUP_LIMIT = 20;

interface MatchInfo {
  asset_id: string;
  post_id: string | null;
  post_title: string | null;
  published_at: string | null;
  published_date: string | null;
  channel_name: string | null;
}

interface MatchEvent {
  asset_id: string;
  id: string;
  title: string;
  parent_title: string | null;
  starts_on: string | null;
}

export function registerImageLookupRoutes(app: Hono<AuthEnv>, db: Database): void {
  app.post("/images/lookup", async (c) => {
    const tooLarge = () =>
      new HTTPException(413, {
        message: `画像が大きすぎます（${LOOKUP_MAX_BYTES / 1024 / 1024} MB まで）`,
      });
    const length = Number(c.req.header("content-length") ?? NaN);
    if (Number.isFinite(length) && length > LOOKUP_MAX_BYTES) throw tooLarge();
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0) throw new HTTPException(400, { message: "画像が空です" });
    if (bytes.byteLength > LOOKUP_MAX_BYTES) throw tooLarge();
    const hash = await imageHash(bytes);
    if (!hash) throw new HTTPException(400, { message: "画像として読めませんでした" });

    const matches = await similarStoredImages(db, hash.phash, { limit: LOOKUP_LIMIT });
    const ids = matches.map((m) => m.asset_id);
    const [info, events] = await Promise.all([
      sql<MatchInfo>`
        select a.id as asset_id, a.post_id,
          -- 題名の無い投稿（トークなど）は「書いた人 日時」で呼ぶ
          case when p.id is not null then public.display_title(p) end as post_title,
          p.published_at::text as published_at, p.published_date::text as published_date,
          ch.name as channel_name
        from public.assets a
        left join public.posts p on p.id = a.post_id
        left join public.channels ch on ch.id = p.channel_id
        where a.id = any(${ids}::uuid[])
      `.execute(db),
      sql<MatchEvent>`
        select a.id as asset_id, e.id, e.title, pe.title as parent_title,
          e.starts_on::text as starts_on
        from public.assets a
        join public.links l on l.to_type = 'event' and l.review_state = 'accepted'
          and ((l.from_type = 'asset' and l.from_id = a.id)
            or (l.from_type = 'post' and l.from_id = a.post_id))
        join public.events e on e.id = l.to_id
        left join public.events pe on pe.id = e.parent_id
        where a.id = any(${ids}::uuid[])
        order by e.starts_on desc nulls last, e.title
      `.execute(db),
    ]);
    const infoOf = new Map(info.rows.map((i) => [i.asset_id, i]));
    return c.json({
      phash: hash.phash,
      matches: matches.map((m) => {
        const i = infoOf.get(m.asset_id);
        // 同じ出来事に、素材と投稿の両方から紐付いていても 1 つにする
        const seen = new Set<string>();
        return {
          asset_id: m.asset_id,
          distance: m.distance,
          width: m.width,
          height: m.height,
          post_id: i?.post_id ?? null,
          post_title: i?.post_title ?? null,
          published_at: i?.published_at ?? null,
          published_date: i?.published_date ?? null,
          channel_name: i?.channel_name ?? null,
          events: events.rows
            .filter((e) => e.asset_id === m.asset_id && !seen.has(e.id) && seen.add(e.id))
            .map((e) => ({
              id: e.id,
              title: e.title,
              parent_title: e.parent_title,
              starts_on: e.starts_on,
            })),
        };
      }),
    });
  });
}
