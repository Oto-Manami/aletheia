// 動画の表紙の画像を裏で付ける（設計書 決定記録 0057）。動画・画像はテストの中で作る架空のもの
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seed } from "@aletheia/db/testing/fixtures";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { StagedFile } from "../src/files.ts";
import { audioMimeOf, extractPoster, probeStreams } from "../src/video-poster.ts";
import { addVideoPosters, nextStagingIndex } from "../src/video-poster-job.ts";
import { type Ctx, withApi } from "./helpers.ts";

type Seed = Awaited<ReturnType<typeof seed>>;

/** 架空の表紙の画像（切り出しの処理の代わりに返す） */
async function jpeg(): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 64, height: 36, channels: 3, background: "#468" } })
      .jpeg()
      .toBuffer(),
  );
}

async function stage(ctx: Ctx, bytes: Uint8Array, index: number, name: string, type: string) {
  const res = await ctx.upload(
    `/files/staging?route=discord&ref=900&index=${index}&name=${name}`,
    bytes,
    type,
  );
  expect(res.status).toBe(201);
  return (await res.json()) as StagedFile;
}

async function intakeWith(ctx: Ctx, d: Seed, staged: StagedFile[], assets: unknown[]) {
  const res = await ctx.call("POST", "/intake", {
    channel_key: "sns:test_account",
    external_id: "poster-1",
    route: "discord",
    route_ref: "900",
    captured_at: "2026-10-12T21:35:00+09:00",
    staged_files: staged,
    draft: {
      version: 1,
      post: { published_at: "2026-10-12T21:30:00+09:00", classification: "public" },
      assets,
      links: [{ from: "post", to_type: "entity", to_id: d.person, role: "author", origin: "rule" }],
    },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function itemOf(ctx: Ctx, id: string) {
  const { rows } = await ctx.c.query<{
    draft: { assets: { ref: string; attributes?: Record<string, unknown> }[] };
    staged_files: StagedFile[];
  }>("select draft, staged_files from public.intake_items where id = $1", [id]);
  return rows[0]!;
}

describe("動画の表紙の画像", () => {
  it("表紙の画像の無い動画にだけ、切り出した画像を仮置きして付ける。承認すると preview で残る", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const video = await stage(ctx, new Uint8Array([1, 2, 3]), 1, "talk.mp4", "video/mp4");
      const other = await stage(ctx, new Uint8Array([4, 5, 6]), 2, "clip.mp4", "video/mp4");
      const given = await stage(ctx, await jpeg(), 3, "clip-poster.jpg", "image/jpeg");
      const id = await intakeWith(
        ctx,
        d,
        [video, other, given],
        [
          { ref: "video-1", media_type: "video", sha256: video.sha256 },
          {
            ref: "video-2",
            media_type: "video",
            sha256: other.sha256,
            attributes: { poster_sha256: given.sha256 },
          },
        ],
      );
      const poster = await jpeg();
      const read: number[] = [];
      const result = await addVideoPosters(ctx.db, ctx.files, {
        extract: (bytes) => {
          read.push(bytes[0]!);
          return Promise.resolve(poster);
        },
      });
      expect(result).toEqual({ added: 1, failed: 0, audio: 0 });
      // 取得先の表紙の画像がある動画は読まない
      expect(read).toEqual([1]);

      const item = await itemOf(ctx, id);
      const added = item.staged_files.at(-1)!;
      expect(item.staged_files).toHaveLength(4);
      expect(added).toMatchObject({ name: "talk-poster.jpg", content_type: "image/jpeg" });
      expect(added.staged_name).toBe("900_04.jpg");
      expect(item.draft.assets[0]!.attributes).toEqual({ poster_sha256: added.sha256 });
      expect(item.draft.assets[1]!.attributes).toEqual({ poster_sha256: given.sha256 });

      // 承認の画面で、縮めた画像として読める
      const thumb = await ctx.call("GET", `/intake/${id}/files/${added.sha256}?size=thumb`);
      expect(thumb.status).toBe(200);
      expect(thumb.headers.get("content-type")).toMatch(/^image\//);

      // もう一度回しても、何もしない
      expect(
        await addVideoPosters(ctx.db, ctx.files, { extract: () => Promise.resolve(poster) }),
      ).toEqual({ added: 0, failed: 0, audio: 0 });

      // 承認すると、表紙の画像は動画の素材の preview として残る
      expect((await ctx.call("POST", `/intake/${id}/approve`, {})).status).toBe(200);
      const { rows } = await ctx.c.query<{ sha256: string }>(
        `select f.sha256 from public.asset_files f join public.assets a on a.id = f.asset_id
          where f.variant = 'preview' and a.sha256 = $1`,
        [video.sha256],
      );
      expect(rows.map((r) => r.sha256)).toEqual([added.sha256]);
    }));

  it("切り出せない動画は、失敗として数え、同じ回では読み直さない", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const video = await stage(ctx, new Uint8Array([1]), 1, "broken.mp4", "video/mp4");
      const id = await intakeWith(
        ctx,
        d,
        [video],
        [{ ref: "video-1", media_type: "video", sha256: video.sha256 }],
      );
      const skip = new Set<string>();
      let calls = 0;
      const extract = () => {
        calls++;
        return Promise.resolve(null);
      };
      expect(await addVideoPosters(ctx.db, ctx.files, { skip, extract })).toEqual({
        added: 0,
        failed: 1,
        audio: 0,
      });
      expect(await addVideoPosters(ctx.db, ctx.files, { skip, extract })).toEqual({
        added: 0,
        failed: 0,
        audio: 0,
      });
      expect(calls).toBe(1);
      expect((await itemOf(ctx, id)).staged_files).toHaveLength(1);
    }));
});

describe("映像の無い動画は音声に直す", () => {
  it("中身に映像が無ければ、表紙を作らず、素材の種類と形式・仮置きのファイルの形式を音声にする", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const voice = await stage(ctx, new Uint8Array([7, 7, 7]), 1, "talk.m4a", "video/mp4");
      const clip = await stage(ctx, new Uint8Array([8, 8, 8]), 2, "clip.mp4", "video/mp4");
      const id = await intakeWith(
        ctx,
        d,
        [voice, clip],
        [
          { ref: "a1", media_type: "video", sha256: voice.sha256, mime_type: "video/mp4" },
          { ref: "a2", media_type: "video", sha256: clip.sha256, mime_type: "video/mp4" },
        ],
      );
      const poster = await jpeg();
      const extracted: number[] = [];
      const result = await addVideoPosters(ctx.db, ctx.files, {
        probe: (bytes) =>
          Promise.resolve(
            bytes[0] === 7 ? { video: false, audio: true } : { video: true, audio: true },
          ),
        extract: (bytes) => {
          extracted.push(bytes[0]!);
          return Promise.resolve(poster);
        },
      });
      expect(result).toEqual({ added: 1, failed: 0, audio: 1 });
      // 音声には表紙を作らない
      expect(extracted).toEqual([8]);
      const { rows } = await ctx.c.query<{
        draft: { assets: Record<string, unknown>[] };
        staged_files: StagedFile[];
      }>("select draft, staged_files from public.intake_items where id = $1", [id]);
      expect(rows[0]!.draft.assets[0]).toMatchObject({
        media_type: "audio",
        mime_type: "audio/mp4",
      });
      expect(rows[0]!.draft.assets[0]!["attributes"]).toBeUndefined();
      expect(rows[0]!.draft.assets[1]).toMatchObject({ media_type: "video" });
      expect(rows[0]!.staged_files.map((f) => f.content_type)).toEqual([
        "audio/mp4",
        "video/mp4",
        "image/jpeg",
      ]);
      // もう一度回しても、何もしない
      expect(
        await addVideoPosters(ctx.db, ctx.files, {
          probe: () => Promise.resolve({ video: false, audio: true }),
          extract: () => Promise.resolve(poster),
        }),
      ).toEqual({ added: 0, failed: 0, audio: 0 });
    }));

  it("形式の名前を音声に直す", () => {
    expect(audioMimeOf("video/mp4")).toBe("audio/mp4");
    expect(audioMimeOf("video/quicktime")).toBe("audio/mp4");
    expect(audioMimeOf("video/webm")).toBe("audio/webm");
    expect(audioMimeOf(null)).toBe("audio/mp4");
  });
});

describe("仮置きの番号", () => {
  it("同じ参照の名前の番号の次（名前が読めなければ数の次）", () => {
    const f = (staged_name: string) => ({ staged_name }) as StagedFile;
    expect(nextStagingIndex([f("900_01.mp4"), f("900_03.jpg")], "900")).toBe(4);
    expect(nextStagingIndex([f("other_09.mp4")], "900")).toBe(2);
    expect(nextStagingIndex([], "900")).toBe(1);
  });
});

// サーバーと同じく ffmpeg で切り出す（ffmpeg の無い環境では飛ばす）
const hasFfmpeg = (() => {
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

describe.skipIf(!hasFfmpeg)("ffmpeg での切り出し", () => {
  it("動画の 1 コマを JPEG にする。1 秒より短い動画は最初のコマ。動画でなければ null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "poster-test-"));
    try {
      const make = (seconds: string, name: string) => {
        const out = join(dir, name);
        execFileSync("ffmpeg", [
          "-v",
          "error",
          "-f",
          "lavfi",
          "-i",
          `testsrc=size=320x240:rate=10:duration=${seconds}`,
          "-pix_fmt",
          "yuv420p",
          out,
        ]);
        return new Uint8Array(readFileSync(out));
      };
      for (const video of [make("2", "long.mp4"), make("0.5", "short.mp4")]) {
        const poster = await extractPoster(video);
        expect(poster).not.toBeNull();
        const meta = await sharp(poster!).metadata();
        expect(meta).toMatchObject({ format: "jpeg", width: 320, height: 240 });
      }
      expect(await extractPoster(new Uint8Array([1, 2, 3]))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ffprobe で映像・音声を見分ける。曲のジャケットは映像に数えない。読めなければ null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "probe-test-"));
    try {
      const run = (args: string[], name: string) => {
        const out = join(dir, name);
        execFileSync("ffmpeg", ["-v", "error", ...args, out]);
        return new Uint8Array(readFileSync(out));
      };
      const sine = ["-f", "lavfi", "-i", "sine=frequency=440:duration=1"];
      const video = ["-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=1"];
      // m4a（mp4 の入れ物の音声だけのもの）
      expect(await probeStreams(run([...sine, "-c:a", "aac", "-f", "mp4"], "voice.m4a"))).toEqual({
        video: false,
        audio: true,
      });
      expect(
        await probeStreams(
          run([...video, ...sine, "-pix_fmt", "yuv420p", "-shortest"], "both.mp4"),
        ),
      ).toEqual({ video: true, audio: true });
      // ジャケット付きの mp3
      const cover = join(dir, "cover.png");
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        "color=c=blue:s=64x64",
        "-frames:v",
        "1",
        cover,
      ]);
      expect(
        await probeStreams(
          run(
            [
              ...sine,
              "-i",
              cover,
              "-map",
              "0:a",
              "-map",
              "1:v",
              "-c:a",
              "libmp3lame",
              "-c:v",
              "png",
              "-disposition:v",
              "attached_pic",
            ],
            "song.mp3",
          ),
        ),
      ).toEqual({ video: false, audio: true });
      expect(await probeStreams(new Uint8Array([1, 2, 3]))).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("ffmpeg が無ければ、切り出せない動画と分けて知らせる", async () => {
    await expect(
      extractPoster(new Uint8Array([1]), { ffmpegPath: "/nonexistent/ffmpeg" }),
    ).rejects.toThrow("ffmpeg が見つかりません");
  });
});
