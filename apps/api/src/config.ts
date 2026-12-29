import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

// 設定は環境変数で渡す（手元の PC でもサーバー用の機械でも同じコードで動かす。決定記録 0002・0022）
const schema = z.object({
  DATABASE_URL: z.string().min(1),
  /** Discord の Bot・自動の収集の処理など、運営者の代わりに API を呼ぶ仕組みが使う鍵 */
  API_SERVICE_TOKEN: z.string().min(32, "API_SERVICE_TOKEN は 32 文字以上にしてください"),
  /** 閲覧サイトのログインを確かめる公開鍵の場所（Supabase の JWKS） */
  SUPABASE_JWKS_URL: z.url(),
  PORT: z.coerce.number().int().positive().default(8787),
  /** 待ち受けるアドレス。既定は同じ機械からだけ（他の機械からは SSH のポート転送などで届かせる） */
  HOST: z.string().min(1).default("127.0.0.1"),
  /** ブラウザから API を呼んでよい閲覧サイトの URL。カンマ区切り（例: https://viewer.example.com） */
  VIEWER_ORIGINS: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url())),
  /**
   * 一覧用の縮めた画像を、この機械のディスクにも置く場所（使い捨て。決定記録 0062）。off で使わない
   */
  THUMBNAIL_CACHE_DIR: z.string().default(join(homedir(), ".cache", "aletheia", "thumbnails")),
  /**
   * 縮めた画像の置き場にする Cloudflare R2（決定記録 0086）。4 つそろえると使う。鍵は縮めた画像の
   * バケットだけに絞ったもの。使うときは、閲覧サイトは期限つきの URL で R2 から直接読む
   */
  THUMBNAIL_R2_ACCOUNT_ID: z.string().optional(),
  THUMBNAIL_R2_ACCESS_KEY_ID: z.string().optional(),
  THUMBNAIL_R2_SECRET_ACCESS_KEY: z.string().optional(),
  THUMBNAIL_R2_BUCKET: z.string().optional(),
  /** ログインした人の役割を覚えておく秒数（0 で覚えない。決定記録 0062） */
  ROLE_CACHE_SECONDS: z.coerce.number().int().min(0).max(600).default(60),
  /** 画像の見た目のハッシュを裏で計算するか（on / off。決定記録 0069） */
  IMAGE_HASH_JOB: z.enum(["on", "off"]).default("on"),
  /** 表紙の画像の無い動画に、裏で表紙の画像を付けるか（on / off。ffmpeg を使う） */
  VIDEO_POSTER_JOB: z.enum(["on", "off"]).default("on"),
  /** 動画から表紙の画像を切り出す ffmpeg のコマンド */
  FFMPEG_PATH: z.string().default("ffmpeg"),
  /** 動画に映像があるかを調べる ffprobe のコマンド（映像の無いものは音声に直す） */
  FFPROBE_PATH: z.string().default("ffprobe"),
  /** どの下書きにも紐付いていない仮置きのファイルを、1 日 1 回ごみ箱に移すか（on / off） */
  STAGING_CLEANUP_JOB: z.enum(["on", "off"]).default("on"),
  /** 仮置きの片付けで、置いてから何日たったものを移すか（それより新しいものは、下書きを作る途中かもしれない） */
  STAGING_CLEANUP_DAYS: z.coerce.number().int().min(1).default(7),
  /**
   * この機械のファイルの控え（ops/file-mirror）の場所。動画の再生で、同じファイルがあればここから読む
   * （決定記録 0097）。無ければ保存先から読む。off で使わない
   */
  MEDIA_MIRROR_DIR: z.string().default(join(homedir(), "file-mirror", "current")),
  /** ファイルの保存先。drive（本番）か local（開発用。手元のフォルダ） */
  FILE_STORE: z.enum(["drive", "local"]).default("local"),
  LOCAL_STORE_DIR: z.string().default(".files"),
  /** Drive に接続するための、専用アカウントの OAuth の設定（FILE_STORE=drive のとき） */
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REFRESH_TOKEN: z.string().optional(),
  /** アーカイブの最上位のフォルダの ID */
  DRIVE_ROOT_FOLDER_ID: z.string().optional(),
});

export type Config = z.output<typeof schema>;

const driveKeys = [
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REFRESH_TOKEN",
  "DRIVE_ROOT_FOLDER_ID",
] as const;

const thumbnailR2Keys = [
  "THUMBNAIL_R2_ACCOUNT_ID",
  "THUMBNAIL_R2_ACCESS_KEY_ID",
  "THUMBNAIL_R2_SECRET_ACCESS_KEY",
  "THUMBNAIL_R2_BUCKET",
] as const;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = schema.safeParse(env);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `- ${i.path.join(".")}: ${i.message}`);
    throw new Error(`設定が足りないか、正しくありません:\n${problems.join("\n")}`);
  }
  if (result.data.FILE_STORE === "drive") {
    const missing = driveKeys.filter((k) => !result.data[k]);
    if (missing.length > 0) {
      throw new Error(`FILE_STORE=drive には次の設定が必要です: ${missing.join(", ")}`);
    }
  }
  const r2Set = thumbnailR2Keys.filter((k) => result.data[k]);
  if (r2Set.length > 0 && r2Set.length < thumbnailR2Keys.length) {
    const missing = thumbnailR2Keys.filter((k) => !result.data[k]);
    throw new Error(`縮めた画像の R2 には次の設定も必要です: ${missing.join(", ")}`);
  }
  return result.data;
}

/** 縮めた画像の R2 の設定（そろっていなければ null） */
export function thumbnailR2Of(config: Config) {
  const accountId = config.THUMBNAIL_R2_ACCOUNT_ID;
  const accessKeyId = config.THUMBNAIL_R2_ACCESS_KEY_ID;
  const secretAccessKey = config.THUMBNAIL_R2_SECRET_ACCESS_KEY;
  const bucket = config.THUMBNAIL_R2_BUCKET;
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket };
}
