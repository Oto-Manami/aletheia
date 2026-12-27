import { createDb } from "@aletheia/db/client";
import { serve } from "@hono/node-server";
import { DriveFileStore, type FileStore, LocalFileStore, R2FileStore } from "@aletheia/storage";
import { createRemoteJWKSet } from "jose";
import { createApp } from "./app.ts";
import { RoleCache } from "./auth.ts";
import { loadConfig, thumbnailR2Of } from "./config.ts";
import { startImageHashJob } from "./image-hash-job.ts";
import { startStagingCleanupJob } from "./staging-cleanup.ts";
import { ThumbnailCache } from "./thumbnail-cache.ts";
import { startVideoPosterJob } from "./video-poster-job.ts";

const config = loadConfig();
const db = createDb(config.DATABASE_URL);
const files: FileStore =
  config.FILE_STORE === "drive"
    ? new DriveFileStore({
        clientId: config.GOOGLE_CLIENT_ID ?? "",
        clientSecret: config.GOOGLE_CLIENT_SECRET ?? "",
        refreshToken: config.GOOGLE_REFRESH_TOKEN ?? "",
        rootFolderId: config.DRIVE_ROOT_FOLDER_ID ?? "",
      })
    : new LocalFileStore(config.LOCAL_STORE_DIR);
// 縮めた画像の置き場を R2 にする（決定記録 0086）。そのときは、ディスクの置き場（0062 の A）は使わない
const r2 = thumbnailR2Of(config);
const thumbnailFiles = r2 ? new R2FileStore(r2) : undefined;
const useDiskCache = !thumbnailFiles && config.THUMBNAIL_CACHE_DIR !== "off";
const app = createApp(
  db,
  {
    serviceToken: config.API_SERVICE_TOKEN,
    getKey: createRemoteJWKSet(new URL(config.SUPABASE_JWKS_URL)),
    ...(config.ROLE_CACHE_SECONDS > 0
      ? { roleCache: new RoleCache(config.ROLE_CACHE_SECONDS * 1000) }
      : {}),
  },
  files,
  {
    viewerOrigins: config.VIEWER_ORIGINS,
    ...(config.MEDIA_MIRROR_DIR !== "off" ? { mirrorDir: config.MEDIA_MIRROR_DIR } : {}),
    ...(thumbnailFiles ? { thumbnailFiles } : {}),
    ...(useDiskCache ? { thumbnailCache: new ThumbnailCache(config.THUMBNAIL_CACHE_DIR) } : {}),
  },
);

// 画像の見た目のハッシュを裏で計算する（設計書 決定記録 0069）
if (config.IMAGE_HASH_JOB === "on") startImageHashJob(db, files);
// 表紙の画像の無い動画に、動画から切り出した表紙の画像を付ける（設計書 決定記録 0057）
if (config.VIDEO_POSTER_JOB === "on") {
  startVideoPosterJob(db, files, {
    poster: { ffmpegPath: config.FFMPEG_PATH, ffprobePath: config.FFPROBE_PATH },
  });
}
// どの下書きにも紐付いていない仮置きのファイルを、1 日 1 回ごみ箱に移す（Issue #71）
if (config.STAGING_CLEANUP_JOB === "on") {
  startStagingCleanupJob(db, files, { olderThanDays: config.STAGING_CLEANUP_DAYS });
}

serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) => {
  console.log(`API を起動しました: http://${config.HOST}:${info.port}`);
});
