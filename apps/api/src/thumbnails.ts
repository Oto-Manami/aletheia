// 一覧用の縮めた画像（サムネイル）
//
// 閲覧サイトの一覧は、元のサイトの画像ではなく、保存した原本から作った縮めた画像を出す。
// 元のサイトが消えても・ほかのサイトからの読み込みを断るサイトでも見られるようにするため。
// - 最初に見るときに原本から作り、保存先に置いて asset_files に variant = thumbnail で記録する。
//   次からは置いたものを返す
// - 縮めた画像の保存先は、原本の保存先と別にできる（thumbnailFiles。配信の速い保存先に替えられるように）
// - 縮めた画像は原本から作り直せる。読めなくなっていたら作り直す
// - 動画は、取り込んだときに残した表紙の画像（variant = preview）から作る（設計書 決定記録 0057）

import { createHash } from "node:crypto";
import type { Database } from "@aletheia/db/client";
import { type FileStore, thumbnailLocation } from "@aletheia/storage";
import sharp from "sharp";

/** 縮めた画像の長い辺（ピクセル）。一覧のタイルを 2 倍の画素密度で出しても足りる大きさ */
export const THUMBNAIL_EDGE = 480;
export const THUMBNAIL_CONTENT_TYPE = "image/webp";
const CONTENT_TYPE = THUMBNAIL_CONTENT_TYPE;

export interface Thumbnail {
  bytes: Uint8Array;
  contentType: string;
}

/** 画像を、長い辺が THUMBNAIL_EDGE に収まるように縮める（小さい画像は引き伸ばさない。向きの情報は反映する） */
export async function shrink(original: Uint8Array): Promise<Uint8Array> {
  const out = await sharp(original, { failOn: "none" })
    .rotate()
    .resize({
      width: THUMBNAIL_EDGE,
      height: THUMBNAIL_EDGE,
      fit: "inside",
      withoutEnlargement: true,
    })
    .webp({ quality: 80 })
    .toBuffer();
  return new Uint8Array(out);
}

/**
 * 画像の素材の原本の在りか（保存先の鍵）。原本を保存していない素材（記録だけの素材）は、
 * 同じ中身（SHA-256）の素材、それも無ければ同じまとまり（content_group。承認の画面で「同じ画像」と
 * 確かめたもの。決定記録 0069）の素材が保存している原本を使う
 */
async function originalKeyOf(
  db: Database,
  asset: { id: string; sha256: string | null; content_group_id: string | null },
  provider: string,
): Promise<string | null> {
  const own = await db
    .selectFrom("asset_files")
    .select("storage_key")
    .where("asset_id", "=", asset.id)
    .where("variant", "=", "original")
    .where("provider", "=", provider)
    .executeTakeFirst();
  if (own) return own.storage_key;
  const twinBy = (column: "b.sha256" | "b.content_group_id", value: string) =>
    db
      .selectFrom("assets as b")
      .innerJoin("asset_files as f", "f.asset_id", "b.id")
      .select("f.storage_key")
      .where(column, "=", value)
      .where("b.media_type", "=", "image")
      .where("f.variant", "=", "original")
      .where("f.provider", "=", provider)
      .orderBy("b.created_at")
      .executeTakeFirst();
  if (asset.sha256) {
    const same = await twinBy("b.sha256", asset.sha256);
    if (same) return same.storage_key;
  }
  if (asset.content_group_id) {
    const group = await twinBy("b.content_group_id", asset.content_group_id);
    if (group) return group.storage_key;
  }
  return null;
}

/** 同じ素材の縮めた画像を、同時に 2 回作らない */
const making = new Map<string, Promise<Thumbnail | null>>();

/**
 * 素材の縮めた画像を返す。まだ無ければ原本から作って置く。
 * 画像・動画でない素材・元のファイル（動画は表紙の画像）を保存していない素材・読めない素材は null
 */
export function thumbnailOf(
  db: Database,
  originals: FileStore,
  thumbnails: FileStore,
  assetId: string,
): Promise<Thumbnail | null> {
  const running = making.get(assetId);
  if (running) return running;
  const made = make(db, originals, thumbnails, assetId).finally(() => making.delete(assetId));
  making.set(assetId, made);
  return made;
}

async function make(
  db: Database,
  originals: FileStore,
  thumbnails: FileStore,
  assetId: string,
): Promise<Thumbnail | null> {
  const asset = await db
    .selectFrom("assets")
    .select(["id", "media_type", "classification", "sha256", "content_group_id"])
    .where("id", "=", assetId)
    .executeTakeFirst();
  if (!asset || (asset.media_type !== "image" && asset.media_type !== "video")) return null;
  // 縮める元: 画像は原本、動画は表紙の画像
  const sourceVariant = asset.media_type === "video" ? "preview" : "original";
  const rows = await db
    .selectFrom("asset_files")
    .select(["id", "variant", "provider", "storage_key"])
    .where("asset_id", "=", assetId)
    .where("variant", "in", [sourceVariant, "thumbnail"])
    .execute();

  const existing = rows.find(
    (f) => f.variant === "thumbnail" && f.provider === thumbnails.provider,
  );
  if (existing) {
    try {
      return { bytes: await thumbnails.get(existing.storage_key), contentType: CONTENT_TYPE };
    } catch {
      // 置いたものを読めない（消えた）ときは、記録を消して作り直す
      await db.deleteFrom("asset_files").where("id", "=", existing.id).execute();
    }
  }

  // 画像で原本を保存していない（記録だけの）素材は、同じ画像を保存している素材の原本から作る
  const originalKey =
    rows.find((f) => f.variant === sourceVariant && f.provider === originals.provider)
      ?.storage_key ??
    (asset.media_type === "image" ? await originalKeyOf(db, asset, originals.provider) : null);
  if (!originalKey) return null;
  let bytes: Uint8Array;
  try {
    bytes = await shrink(await originals.get(originalKey));
  } catch {
    return null; // 原本を読めない・画像として読めない
  }
  // 置けなくても、作った画像は返す（次に見るときにまた作る）
  try {
    const place = thumbnailLocation(assetId, "webp");
    const stored = await thumbnails.put(place.folder, place.name, bytes, CONTENT_TYPE);
    await db
      .insertInto("asset_files")
      .values({
        asset_id: assetId,
        variant: "thumbnail",
        provider: thumbnails.provider,
        storage_key: stored.key,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        byte_size: bytes.byteLength,
        verified_at: new Date(),
        classification: asset.classification,
      })
      .onConflict((oc) => oc.columns(["provider", "storage_key"]).doNothing())
      .execute();
  } catch (e) {
    console.error(e);
  }
  return { bytes, contentType: CONTENT_TYPE };
}

/**
 * 画像の素材の原本（出来事の画面などで、縮めた画像から開く元の画像）。原本を保存していない素材
 * （同じ画像を別の素材が保存している、記録だけの素材）は、保存している素材の原本を返す（originalKeyOf）。
 * 画像でない素材・原本を読めない素材は null
 */
export async function originalOf(
  db: Database,
  originals: FileStore,
  assetId: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const asset = await db
    .selectFrom("assets")
    .select(["id", "media_type", "mime_type", "sha256", "content_group_id"])
    .where("id", "=", assetId)
    .executeTakeFirst();
  if (!asset || asset.media_type !== "image") return null;
  const key = await originalKeyOf(db, asset, originals.provider);
  if (!key) return null;
  try {
    const bytes = await originals.get(key);
    const contentType = asset.mime_type?.startsWith("image/") ? asset.mime_type : "image/jpeg";
    return { bytes, contentType };
  } catch {
    return null;
  }
}

/** 動画・音声の原本を API から返す上限（閲覧サイトが全部を読んで再生するため） */
export const MAX_MEDIA_BYTES = 300 * 1024 * 1024;

/**
 * 動画・音声の素材の原本（出来事の画面などで再生する）。原本が無い・大きすぎるものは null（too_large で分ける）
 */
export async function mediaOf(
  db: Database,
  originals: FileStore,
  assetId: string,
): Promise<{ bytes: Uint8Array; contentType: string } | "too_large" | null> {
  const row = await db
    .selectFrom("assets as a")
    .innerJoin("asset_files as f", "f.asset_id", "a.id")
    .select(["a.media_type", "a.mime_type", "f.storage_key", "f.byte_size"])
    .where("a.id", "=", assetId)
    .where("a.media_type", "in", ["video", "audio"])
    .where("f.variant", "=", "original")
    .where("f.provider", "=", originals.provider)
    .executeTakeFirst();
  if (!row) return null;
  if (row.byte_size !== null && Number(row.byte_size) > MAX_MEDIA_BYTES) return "too_large";
  try {
    const bytes = await originals.get(row.storage_key);
    const prefix = `${row.media_type}/`;
    const contentType = row.mime_type?.startsWith(prefix)
      ? row.mime_type
      : row.media_type === "audio"
        ? "audio/mp4"
        : "video/mp4";
    return { bytes, contentType };
  } catch {
    return null;
  }
}
