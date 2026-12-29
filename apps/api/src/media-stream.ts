// 動画・音声を、必要な所だけ読んで再生する（設計書 決定記録 0097）
//
// | メソッド | パス                  | 内容                                                                  |
// |----------|-----------------------|-----------------------------------------------------------------------|
// | GET      | /assets/:id/media-url | 再生用の期限つきの住所（ログインした利用者。閲覧者を含む）            |
// | GET      | /media/:token         | その住所の中身。範囲を指定した読み込み（Range）に応える（認証なし）   |
//
// - ブラウザの再生（<video>）はログインのトークンを送れないので、期限つきの住所を渡す。住所は 1 つの素材にしか
//   使えず、API の鍵から作った署名で確かめる。範囲は /assets/:id/media と同じ（ログインした利用者の全員）
// - 中身は、この機械のファイルの控え（決定記録 0023）に同じファイルがあればそこから、無ければ保存先から読む。
//   控えは毎朝の写しなので、新しい動画は保存先から読む

import { createHmac, timingSafeEqual } from "node:crypto";
import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Database } from "@aletheia/db/client";
import { type FileRange, type FileStore, finalLocation, openFileRange } from "@aletheia/storage";
import type { Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import type { AuthEnv } from "./auth.ts";

/** 住所の期限。刻みの中では同じ住所になり、ブラウザが読んだ分を使い回せる */
const URL_SECONDS = 6 * 3600;
const URL_STEP_SECONDS = 30 * 60;

export interface MediaStreamOptions {
  /** 住所の署名のもとにする鍵（API の鍵） */
  secret: string;
  /** この機械のファイルの控えの場所（無ければ使わない） */
  mirrorDir?: string | undefined;
  now?: () => number;
}

function sign(secret: string, assetId: string, expires: number): string {
  // API の鍵そのものは使わず、この用途だけの鍵を作ってから署名する
  const key = createHmac("sha256", secret).update("aletheia media url v1").digest();
  return createHmac("sha256", key).update(`${assetId}.${expires}`).digest("base64url");
}

export function mediaToken(secret: string, assetId: string, now: number = Date.now()) {
  const at = Math.floor(now / 1000 / URL_STEP_SECONDS) * URL_STEP_SECONDS;
  const expires = at + URL_SECONDS;
  return { token: `${assetId}.${expires}.${sign(secret, assetId, expires)}`, expires };
}

/** 正しい署名で、期限の中なら素材の ID を返す */
export function readMediaToken(
  secret: string,
  token: string,
  now: number = Date.now(),
): string | null {
  const [assetId, expiresText, signature, ...rest] = token.split(".");
  if (!assetId || !expiresText || !signature || rest.length > 0) return null;
  if (!z.uuid().safeParse(assetId).success || !/^\d{1,12}$/.test(expiresText)) return null;
  const expires = Number(expiresText);
  const expected = Buffer.from(sign(secret, assetId, expires));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  return expires * 1000 > now ? assetId : null;
}

/** Range の見出しの読み方。none は指定なし（全部）、invalid は読めない範囲 */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "none" | "invalid" {
  if (!header) return "none";
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  // 読めない書き方・いくつもの範囲は、指定が無かったことにする（全部を返してよい決まり）
  if (!m || (m[1] === "" && m[2] === "")) return "none";
  if (m[1] === "") {
    const tail = Number(m[2]);
    if (tail === 0 || size === 0) return "invalid";
    return { start: Math.max(0, size - tail), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || end < start) return "invalid";
  return { start, end };
}

interface MediaRow {
  media_type: string;
  mime_type: string | null;
  position: number | null;
  storage_key: string;
  byte_size: string | number | null;
  external_id: string | null;
  published_at: Date | null;
  published_date: string | null;
  channel_kind: string | null;
  channel_key: string | null;
}

async function mediaRow(
  db: Database,
  provider: string,
  assetId: string,
): Promise<MediaRow | undefined> {
  const row = await db
    .selectFrom("assets as a")
    .innerJoin("asset_files as f", "f.asset_id", "a.id")
    .leftJoin("posts as p", "p.id", "a.post_id")
    .leftJoin("channels as ch", "ch.id", "p.channel_id")
    .select([
      "a.media_type",
      "a.mime_type",
      "a.position",
      "f.storage_key",
      "f.byte_size",
      "p.external_id",
      "p.published_at",
      "p.published_date",
      "ch.kind as channel_kind",
      "ch.key as channel_key",
    ])
    .where("a.id", "=", assetId)
    .where("a.media_type", "in", ["video", "audio"])
    .where("f.variant", "=", "original")
    .where("f.provider", "=", provider)
    .executeTakeFirst();
  return row
    ? { ...row, published_at: row.published_at ? new Date(row.published_at) : null }
    : undefined;
}

/**
 * この機械の控えの中の、同じファイルの場所。保存先と同じフォルダの構成（finalLocation）で探し、大きさも
 * 同じものだけを使う。見つからなければ null（保存先から読む）
 */
export async function mirroredPath(mirrorDir: string, row: MediaRow): Promise<string | null> {
  if (row.byte_size === null || !row.external_id || !row.channel_kind || !row.channel_key) {
    return null;
  }
  const place = finalLocation({
    channelKind: row.channel_kind,
    channelKey: row.channel_key,
    externalId: row.external_id,
    publishedAt: row.published_at,
    publishedDate: row.published_date,
    capturedAt: null,
    position: row.position ?? 1,
    extension: "bin",
  });
  const folder = join(mirrorDir, ...place.folder);
  const stem = place.name.replace(/bin$/, "");
  try {
    for (const name of await readdir(folder)) {
      if (!name.startsWith(stem)) continue;
      const path = join(folder, name);
      const info = await stat(path);
      if (info.isFile() && info.size === Number(row.byte_size)) return path;
    }
  } catch {
    // 控えにそのフォルダが無い
  }
  return null;
}

export function registerMediaStream(
  app: Hono<AuthEnv>,
  db: Database,
  files: FileStore | undefined,
  options: MediaStreamOptions,
): void {
  const now = options.now ?? Date.now;
  // 控えの中の場所は、見つかったものだけ覚える（再生中は同じ動画を何度も読む）
  const known = new Map<string, string>();

  const open = async (row: MediaRow, start: number, end?: number): Promise<FileRange | null> => {
    if (options.mirrorDir) {
      const path =
        known.get(row.storage_key) ?? (await mirroredPath(options.mirrorDir, row)) ?? undefined;
      if (path) {
        try {
          const range = await openFileRange(path, start, end);
          if (known.size > 500) known.clear();
          known.set(row.storage_key, path);
          return range;
        } catch {
          known.delete(row.storage_key);
        }
      }
    }
    if (!files?.openRange) throw new HTTPException(501, { message: "この保存先では使えません" });
    return files.openRange(row.storage_key, start, end);
  };

  app.get("/media/:token", async (c: Context<AuthEnv>) => {
    const assetId = readMediaToken(options.secret, c.req.param("token") ?? "", now());
    if (!assetId) {
      throw new HTTPException(401, { message: "住所が正しくないか、期限が切れています" });
    }
    if (!files) throw new HTTPException(503, { message: "ファイルの保存先が設定されていません" });
    const row = await mediaRow(db, files.provider, assetId);
    if (!row) throw new HTTPException(404, { message: "見つかりません" });
    let size = row.byte_size === null ? null : Number(row.byte_size);
    if (size === null) {
      const probe = await open(row, 0, 0);
      await probe?.body.cancel();
      if (!probe) throw new HTTPException(404, { message: "見つかりません" });
      size = probe.size;
    }
    const prefix = `${row.media_type}/`;
    const headers: Record<string, string> = {
      "content-type": row.mime_type?.startsWith(prefix)
        ? row.mime_type
        : row.media_type === "audio"
          ? "audio/mp4"
          : "video/mp4",
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      // 閲覧サイト（別の住所）の <video> から読めるようにする
      "cross-origin-resource-policy": "cross-origin",
    };
    const wanted = parseRange(c.req.header("range"), size);
    if (wanted === "invalid") {
      return new Response(null, {
        status: 416,
        headers: { ...headers, "content-range": `bytes */${size}` },
      });
    }
    const partial = wanted !== "none";
    const { start, end } = partial ? wanted : { start: 0, end: size - 1 };
    headers["content-length"] = String(end - start + 1);
    if (partial) headers["content-range"] = `bytes ${start}-${end}/${size}`;
    const status = partial ? 206 : 200;
    if (c.req.method === "HEAD") return new Response(null, { status, headers });
    let range: FileRange | null;
    try {
      range = await open(row, start, end);
    } catch (e) {
      if (e instanceof HTTPException) throw e;
      console.error(`動画を読めません: ${assetId}: ${e instanceof Error ? e.message : String(e)}`);
      throw new HTTPException(502, { message: "保存先から読めませんでした" });
    }
    // 記録の大きさと実際が違う（中身が変わった）ときは、途中で切れた動画を返さない
    if (!range || range.start !== start || range.end !== end) {
      await range?.body.cancel();
      throw new HTTPException(502, { message: "保存先のファイルの大きさが、記録と違います" });
    }
    return new Response(range.body, { status, headers });
  });
}

/** 再生用の住所を渡す（ログインした利用者。requireMember の後に登録する） */
export function registerMediaUrl(
  app: Hono<AuthEnv>,
  db: Database,
  files: FileStore | undefined,
  options: MediaStreamOptions,
): void {
  const now = options.now ?? Date.now;
  app.get("/assets/:id/media-url", async (c) => {
    if (!files) throw new HTTPException(503, { message: "ファイルの保存先が設定されていません" });
    if (!files.openRange) throw new HTTPException(501, { message: "この保存先では使えません" });
    const id = z.uuid().safeParse(c.req.param("id"));
    if (!id.success || !(await mediaRow(db, files.provider, id.data))) {
      throw new HTTPException(404, { message: "見つかりません" });
    }
    const { token, expires } = mediaToken(options.secret, id.data, now());
    return c.json(
      { path: `/media/${token}`, expires_at: new Date(expires * 1000).toISOString() },
      { headers: { "cache-control": "private, no-store" } },
    );
  });
}
