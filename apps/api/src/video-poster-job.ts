// 表紙の画像の無い動画に、裏で表紙の画像を付ける（設計書 決定記録 0057）
//
// - 承認待ち・保留の下書きの動画のうち、表紙の画像（attributes.poster_sha256）の無いものが対象。
//   取得先のサイトの表紙の画像を付けて届いたもの（X・YouTube など）は、そのまま使う
// - 動画を仮置きの場所から読み、1 コマ切り出して、同じ経路の仮置きの場所に置き、下書きに付ける。
//   承認すると、ほかの表紙の画像と同じく variant = preview で残る（files.ts）
// - 映像の無い動画（m4a の音声が video/mp4 で届いたものなど）は、表紙を作らず、素材の種類を音声（audio）に
//   直す。形式の名前では見分けられないので、ffprobe で中身を見る
// - 1 件ずつ順に行う。切り出せなかったものは、この起動の間は飛ばす

import type { Database } from "@aletheia/db/client";
import { type FileStore, safeSegment } from "@aletheia/storage";
import { sql } from "kysely";
import { type StagedFile, stageFile, stagedFilesOf } from "./files.ts";
import {
  audioMimeOf,
  extractPoster,
  FfmpegMissingError,
  type PosterOptions,
  probeStreams,
  type StreamKinds,
} from "./video-poster.ts";

export interface PosterRunResult {
  /** 表紙の画像を付けた動画の数 */
  added: number;
  /** 読めなかった・切り出せなかった動画の数 */
  failed: number;
  /** 映像が無いので音声に直した数 */
  audio: number;
}

/** 1 回にまとめて読む件数 */
const BATCH = 50;
/** これより大きい動画は読まない（API のメモリに全体を読むため） */
const MAX_VIDEO_BYTES = 500 * 1024 * 1024;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface DraftAsset {
  [key: string]: unknown;
  ref?: unknown;
  media_type?: unknown;
  sha256?: unknown;
  attributes?: Record<string, unknown>;
}

/** 仮置きの名前（<経路の参照>_<番号>.<拡張子>）の番号の、次の番号 */
export function nextStagingIndex(staged: StagedFile[], routeRef: string): number {
  const prefix = `${safeSegment(routeRef)}_`;
  let max = 0;
  for (const f of staged) {
    if (!f.staged_name.startsWith(prefix)) continue;
    const n = Number(/^(\d+)\./.exec(f.staged_name.slice(prefix.length))?.[1]);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return Math.max(max, staged.length) + 1;
}

/** 表紙の画像のファイル名（動画の名前から） */
function posterName(videoName: string): string {
  return `${videoName.replace(/\.[A-Za-z0-9]{1,8}$/, "") || "video"}-poster.jpg`;
}

/**
 * 表紙の画像の無い動画に、無くなるまで表紙の画像を付ける。skip は切り出せなかったもの（呼び出し側で
 * 持ち越す）。extract は切り出しの処理（テストで差し替える）
 */
export async function addVideoPosters(
  db: Database,
  files: FileStore,
  options: {
    skip?: Set<string>;
    pauseMs?: number;
    extract?: (video: Uint8Array) => Promise<Uint8Array | null>;
    probe?: (media: Uint8Array) => Promise<StreamKinds | null>;
    poster?: PosterOptions;
  } = {},
): Promise<PosterRunResult> {
  const skip = options.skip ?? new Set<string>();
  const pause = options.pauseMs ?? 0;
  const extract = options.extract ?? ((video) => extractPoster(video, options.poster));
  const probe = options.probe ?? ((media) => probeStreams(media, options.poster));
  const result: PosterRunResult = { added: 0, failed: 0, audio: 0 };

  // この回で見た下書き（途中で置き換わった下書きを、同じ回で何度も読まない）
  const seen = new Set<string>();
  for (;;) {
    const skipped = [...skip, ...seen];
    const items = await db
      .selectFrom("intake_items")
      .select(["id", "route", "route_ref", "external_id", "draft", "staged_files", "captured_at"])
      .where("state", "in", ["pending", "on_hold"])
      .where(
        sql<boolean>`exists (select 1 from jsonb_array_elements(coalesce(draft -> 'assets', '[]'::jsonb)) a
          where a ->> 'media_type' = 'video' and a ? 'sha256'
            and not coalesce(a -> 'attributes', '{}'::jsonb) ? 'poster_sha256')`,
      )
      .$if(skipped.length > 0, (q) => q.where("id", "not in", skipped))
      .orderBy("captured_at")
      .limit(BATCH)
      .execute();
    if (items.length === 0) break;
    for (const item of items) {
      seen.add(item.id);
      const staged = stagedFilesOf(item.staged_files, files.provider);
      const assets = ((item.draft as { assets?: unknown }).assets ?? []) as DraftAsset[];
      const routeRef = item.route_ref ?? item.external_id;
      let missed = false;
      for (const [index, asset] of assets.entries()) {
        if (asset.media_type !== "video" || typeof asset.sha256 !== "string") continue;
        if (typeof asset.attributes?.["poster_sha256"] === "string") continue;
        const video = staged.find((f) => f.sha256 === asset.sha256);
        if (!video || video.size > MAX_VIDEO_BYTES) {
          missed = true;
          continue;
        }
        const bytes = await files.get(video.storage_key);
        // 映像が無ければ、表紙を作らず音声に直す（調べられなければ、これまでどおり表紙を作ってみる）
        const kinds = await probe(bytes);
        if (kinds && !kinds.video && kinds.audio) {
          const mime = audioMimeOf(
            typeof asset["mime_type"] === "string" ? asset["mime_type"] : video.content_type,
          );
          const at = (key: string) => sql.val(["assets", String(index), key]);
          const changed = await db
            .updateTable("intake_items")
            .set({
              draft: sql`jsonb_set(jsonb_set(draft, ${at("media_type")}::text[], '"audio"'::jsonb),
                ${at("mime_type")}::text[], to_jsonb(${mime}::text))`,
              // 仮置きのファイルの形式も合わせる（承認の画面で音声として流す）
              staged_files: sql`(select coalesce(jsonb_agg(
                  case when f ->> 'sha256' = ${asset.sha256}
                    then jsonb_set(f, '{content_type}', to_jsonb(${mime}::text)) else f end
                  order by n), '[]'::jsonb)
                from jsonb_array_elements(staged_files) with ordinality as t(f, n))`,
            })
            .where("id", "=", item.id)
            .where("captured_at", "=", item.captured_at)
            .where("state", "in", ["pending", "on_hold"])
            .where(sql<boolean>`draft #>> ${at("sha256")}::text[] = ${asset.sha256}`)
            .executeTakeFirst();
          if (Number(changed.numUpdatedRows) > 0) result.audio++;
          if (pause > 0) await wait(pause);
          continue;
        }
        let poster: Uint8Array | null = null;
        try {
          poster = await extract(bytes);
        } catch (e) {
          if (e instanceof FfmpegMissingError) throw e;
        }
        if (!poster) {
          missed = true;
          result.failed++;
          continue;
        }
        const file = await stageFile(files, {
          route: item.route,
          routeRef,
          index: nextStagingIndex(staged, routeRef),
          name: posterName(video.name),
          contentType: "image/jpeg",
          bytes: poster,
        });
        // 下書きの、この動画の表紙の画像だけを書き足す（ほかの裏の処理の書き込みを消さない）。
        // 切り出している間に置き換わった・承認された下書き（決定記録 0054）には付けない。付けられなかった
        // ファイルは、どの下書きにも紐付かないので、仮置きの片付けで消える
        const updated = await db
          .updateTable("intake_items")
          .set({
            draft: sql`jsonb_set(draft, ${sql.val(["assets", String(index), "attributes"])}::text[],
              coalesce(draft #> ${sql.val(["assets", String(index), "attributes"])}::text[], '{}'::jsonb)
                || jsonb_build_object('poster_sha256', ${file.sha256}::text))`,
            staged_files: sql`staged_files || ${JSON.stringify([file])}::jsonb`,
          })
          .where("id", "=", item.id)
          .where("captured_at", "=", item.captured_at)
          .where("state", "in", ["pending", "on_hold"])
          .where(
            sql<boolean>`draft #>> ${sql.val(["assets", String(index), "sha256"])}::text[] = ${asset.sha256}`,
          )
          .executeTakeFirst();
        if (Number(updated.numUpdatedRows) > 0) {
          staged.push(file);
          result.added++;
        }
        if (pause > 0) await wait(pause);
      }
      // 付けられない動画が残る下書きは、この起動の間は飛ばす（毎回読み直さない）
      if (missed) skip.add(item.id);
    }
  }
  return result;
}

/**
 * 起動の少し後と、その後は決まった間隔で、裏で付ける。止めるときは返した関数を呼ぶ
 */
export function startVideoPosterJob(
  db: Database,
  files: FileStore,
  options: {
    firstDelayMs?: number;
    intervalMs?: number;
    pauseMs?: number;
    poster?: PosterOptions;
  } = {},
): () => void {
  const skip = new Set<string>();
  let running = false;
  let stopped = false;
  const run = async () => {
    if (running || stopped) return;
    running = true;
    try {
      const r = await addVideoPosters(db, files, {
        skip,
        pauseMs: options.pauseMs ?? 200,
        ...(options.poster ? { poster: options.poster } : {}),
      });
      if (r.added + r.failed + r.audio > 0) {
        console.log(
          `動画の表紙の画像: ${r.added} 本に付けました（切り出せなかったもの ${r.failed} 本、映像が無いので音声に直したもの ${r.audio} 本）`,
        );
      }
    } catch (e) {
      console.error("動画の表紙の画像を付けられませんでした:", e instanceof Error ? e.message : e);
      // ffmpeg が無いときは、入れるまで試さない
      if (e instanceof FfmpegMissingError) stopped = true;
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void run(), options.firstDelayMs ?? 90_000);
  const timer = setInterval(() => void run(), options.intervalMs ?? 10 * 60 * 1000);
  return () => {
    stopped = true;
    clearTimeout(first);
    clearInterval(timer);
  };
}
