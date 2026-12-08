import { seed } from "@aletheia/db/testing/fixtures";
import { type FileStore, type FolderPath, MemoryFileStore } from "@aletheia/storage";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import type { StagedFile } from "../src/files.ts";
import { signedThumbnailUrl } from "../src/assets.ts";
import { shrink, THUMBNAIL_EDGE } from "../src/thumbnails.ts";
import { type Ctx, discordUser, tokenFor, withApi } from "./helpers.ts";

/** 架空の画像（単色） */
async function picture(width: number, height: number): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width, height, channels: 3, background: "#6688aa" } })
      .jpeg()
      .toBuffer(),
  );
}

/** 画像を 1 枚取り込んで承認し、素材の ID を返す */
async function approvedImage(ctx: Ctx, bytes: Uint8Array): Promise<string> {
  const d = await seed(ctx.c);
  const staged = (await (
    await ctx.upload(
      "/files/staging?route=discord&ref=7001&index=1&name=photo.jpg",
      bytes,
      "image/jpeg",
    )
  ).json()) as StagedFile;
  const created = await ctx.call("POST", "/intake", {
    channel_key: "sns:test_account",
    external_id: "7001",
    route: "discord",
    captured_at: "2026-10-12T21:35:00+09:00",
    staged_files: [staged],
    draft: {
      version: 1,
      post: { published_at: "2026-10-12T21:30:00+09:00", classification: "public" },
      assets: [{ ref: "a0", media_type: "image", sha256: staged.sha256 }],
      links: [{ from: "post", to_type: "entity", to_id: d.person, role: "author", origin: "rule" }],
    },
  });
  const { id } = (await created.json()) as { id: string };
  const approved = await ctx.call("POST", `/intake/${id}/approve`, {});
  return ((await approved.json()) as { assetIds: Record<string, string> }).assetIds["a0"]!;
}

describe("縮めた画像", () => {
  it("長い辺を上限に収め、小さい画像は引き伸ばさない", async () => {
    const big = await sharp(Buffer.from(await shrink(await picture(2000, 1000)))).metadata();
    expect([big.width, big.height, big.format]).toEqual([
      THUMBNAIL_EDGE,
      THUMBNAIL_EDGE / 2,
      "webp",
    ]);
    const small = await sharp(Buffer.from(await shrink(await picture(200, 100)))).metadata();
    expect([small.width, small.height]).toEqual([200, 100]);
  });

  it("保存した原本から作って返し、2 回目は置いたものを返す", () =>
    withApi(async (ctx) => {
      const assetId = await approvedImage(ctx, await picture(1600, 1200));
      const first = await ctx.call("GET", `/assets/${assetId}/thumbnail`);
      expect(first.status).toBe(200);
      expect(first.headers.get("content-type")).toBe("image/webp");
      const bytes = new Uint8Array(await first.arrayBuffer());
      const meta = await sharp(Buffer.from(bytes)).metadata();
      expect([meta.width, meta.height]).toEqual([THUMBNAIL_EDGE, 360]);

      // 置いた場所と記録（原本とは別の variant）
      const { rows } = await ctx.c.query(
        "select variant, storage_key from public.asset_files where asset_id = $1 order by variant",
        [assetId],
      );
      expect(rows.map((r) => (r as { variant: string }).variant)).toEqual([
        "original",
        "thumbnail",
      ]);
      const key = (rows[1] as { storage_key: string }).storage_key;
      expect(ctx.files.pathOf(key)).toBe(`_thumbnails/${assetId.slice(0, 2)}/${assetId}.webp`);

      const second = await ctx.call("GET", `/assets/${assetId}/thumbnail`);
      expect(new Uint8Array(await second.arrayBuffer())).toEqual(bytes);
      const { rows: after } = await ctx.c.query(
        "select count(*)::int as n from public.asset_files where asset_id = $1 and variant = 'thumbnail'",
        [assetId],
      );
      expect((after[0] as { n: number }).n).toBe(1);
    }));

  it("ログインした利用者（閲覧者を含む）に返し、ログインなしには返さない。無い素材は 404", () =>
    withApi(async (ctx) => {
      const assetId = await approvedImage(ctx, await picture(800, 600));
      const viewer = await tokenFor(
        await discordUser(ctx.c, "88888888-8888-4888-8888-888888888888", "viewer"),
      );
      expect(
        (await ctx.call("GET", `/assets/${assetId}/thumbnail`, undefined, viewer)).status,
      ).toBe(200);
      expect((await ctx.call("GET", `/assets/${assetId}/thumbnail`, undefined, null)).status).toBe(
        401,
      );
      expect(
        (await ctx.call("GET", "/assets/00000000-0000-4000-8000-000000000000/thumbnail")).status,
      ).toBe(404);
    }));
});

describe("原本と、出来事の素材の画像", () => {
  it("原本をそのまま返す。記録だけの素材は、同じ画像を保存している素材の原本を返す", () =>
    withApi(async (ctx) => {
      const bytes = await picture(1200, 900);
      const assetId = await approvedImage(ctx, bytes);
      const res = await ctx.call("GET", `/assets/${assetId}/original`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/jpeg");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);

      // 同じ画像を、別の投稿が記録だけ持っている（架空の投稿）
      const { rows } = await ctx.c.query<{ id: string }>(
        `with src as (select post_id, sha256 from public.assets where id = $1),
              p as (
                insert into public.posts (channel_id, external_id, classification)
                select channel_id, 'twin-7002', 'public' from public.posts
                where id = (select post_id from src) returning id
              )
         insert into public.assets (post_id, position, media_type, file_policy, sha256, classification)
         select p.id, 1, 'image', 'reference_only', (select sha256 from src), 'public' from p
         returning id`,
        [assetId],
      );
      const twin = await ctx.call("GET", `/assets/${rows[0]!.id}/original`);
      expect(twin.status).toBe(200);
      expect(new Uint8Array(await twin.arrayBuffer())).toEqual(bytes);
    }));

  it("見た目が同じとして記録だけにした素材（中身が違う）は、同じまとまりの素材の原本から縮めた画像・原本を返す", () =>
    withApi(async (ctx) => {
      const bytes = await picture(1200, 900);
      const assetId = await approvedImage(ctx, bytes);
      // 承認の画面で「同じ画像」と確かめた、中身（SHA-256）の違う記録だけの素材（決定記録 0069）
      const { rows } = await ctx.c.query<{ id: string }>(
        `with src as (select post_id from public.assets where id = $1),
              g as (insert into public.content_groups (kind, representative_asset_id, classification)
                    values ('repost', $1, 'public') returning id),
              up as (update public.assets set content_group_id = (select id from g) where id = $1),
              p as (
                insert into public.posts (channel_id, external_id, classification)
                select channel_id, 'look-alike-7003', 'public' from public.posts
                where id = (select post_id from src) returning id
              )
         insert into public.assets
           (post_id, position, media_type, file_policy, sha256, content_group_id, classification)
         select p.id, 1, 'image', 'reference_only', repeat('c', 64), (select id from g), 'public' from p
         returning id`,
        [assetId],
      );
      const lookAlike = rows[0]!.id;
      const thumb = await ctx.call("GET", `/assets/${lookAlike}/thumbnail`);
      expect(thumb.status).toBe(200);
      expect(thumb.headers.get("content-type")).toBe("image/webp");
      const original = await ctx.call("GET", `/assets/${lookAlike}/original`);
      expect(original.status).toBe(200);
      expect(new Uint8Array(await original.arrayBuffer())).toEqual(bytes);
    }));

  it("ログインした利用者（閲覧者を含む）に返し、ログインなしには返さない。無い素材は 404", () =>
    withApi(async (ctx) => {
      const assetId = await approvedImage(ctx, await picture(400, 300));
      const viewer = await tokenFor(
        await discordUser(ctx.c, "88888888-8888-4888-8888-888888888888", "viewer"),
      );
      expect((await ctx.call("GET", `/assets/${assetId}/original`, undefined, viewer)).status).toBe(
        200,
      );
      expect((await ctx.call("GET", `/assets/${assetId}/original`, undefined, null)).status).toBe(
        401,
      );
      expect(
        (await ctx.call("GET", "/assets/00000000-0000-4000-8000-000000000000/original")).status,
      ).toBe(404);
    }));

  it("出来事の素材に、投稿の画像（原本を持つ素材）を並び順で付けて返す", () =>
    withApi(async (ctx) => {
      const assetId = await approvedImage(ctx, await picture(640, 480));
      const { rows } = await ctx.c.query<{ post_id: string }>(
        "select post_id from public.assets where id = $1",
        [assetId],
      );
      const created = await ctx.call("POST", "/events", {
        kind: "episode",
        title: "試験の番組 第 1 回",
        starts_on: "2026-11-01",
        date_precision: "day",
        classification: "public",
      });
      const { id: eventId } = (await created.json()) as { id: string };
      expect(
        (await ctx.call("POST", `/events/${eventId}/materials`, { post_id: rows[0]!.post_id }))
          .status,
      ).toBe(201);
      const detail = (await (await ctx.call("GET", `/events/${eventId}`)).json()) as {
        materials: { post_id: string; images: { asset_id: string; file_asset_id: string }[] }[];
      };
      expect(detail.materials).toEqual([
        expect.objectContaining({
          post_id: rows[0]!.post_id,
          images: [{ asset_id: assetId, file_asset_id: assetId }],
        }),
      ]);
    }));
});

describe("出来事の素材の動画・音声", () => {
  /** 動画と音声を 1 つずつ取り込んで承認し、投稿と素材の ID を返す */
  async function approvedMedia(ctx: Ctx) {
    const d = await seed(ctx.c);
    const put = async (index: number, name: string, bytes: Uint8Array, type: string) =>
      (await (
        await ctx.upload(
          `/files/staging?route=discord&ref=7101&index=${index}&name=${name}`,
          bytes,
          type,
        )
      ).json()) as StagedFile;
    const video = await put(1, "clip.mp4", new Uint8Array([1, 2, 3, 4]), "video/mp4");
    const audio = await put(2, "voice.m4a", new Uint8Array([5, 6, 7]), "audio/mp4");
    const created = await ctx.call("POST", "/intake", {
      channel_key: "sns:test_account",
      external_id: "7101",
      route: "discord",
      captured_at: "2026-10-12T21:35:00+09:00",
      staged_files: [video, audio],
      draft: {
        version: 1,
        post: { published_at: "2026-10-12T21:30:00+09:00", classification: "public" },
        assets: [
          {
            ref: "v",
            media_type: "video",
            sha256: video.sha256,
            mime_type: "video/mp4",
            duration_ms: 15000,
          },
          { ref: "a", media_type: "audio", sha256: audio.sha256, mime_type: "audio/mp4" },
        ],
        links: [
          { from: "post", to_type: "entity", to_id: d.person, role: "author", origin: "rule" },
        ],
      },
    });
    const { id } = (await created.json()) as { id: string };
    const approved = await ctx.call("POST", `/intake/${id}/approve`, {});
    const ids = ((await approved.json()) as { assetIds: Record<string, string> }).assetIds;
    const { rows } = await ctx.c.query<{ post_id: string }>(
      "select post_id from public.assets where id = $1",
      [ids["v"]],
    );
    return { postId: rows[0]!.post_id, videoId: ids["v"]!, audioId: ids["a"]! };
  }

  it("出来事の素材に、動画・音声（原本を持つもの）を付けて返す。本編かどうかは role で分かる", () =>
    withApi(async (ctx) => {
      const { postId, videoId, audioId } = await approvedMedia(ctx);
      const created = await ctx.call("POST", "/events", {
        kind: "release",
        title: "架空の CM の公開",
        starts_on: "2026-10-12",
        date_precision: "day",
        classification: "public",
      });
      const { id: eventId } = (await created.json()) as { id: string };
      await ctx.call("POST", `/events/${eventId}/materials`, { post_id: postId });
      await ctx.call("POST", `/events/${eventId}/materials/role`, {
        post_id: postId,
        role: "part_of",
      });
      const detail = (await (await ctx.call("GET", `/events/${eventId}`)).json()) as {
        materials: { role: string; media: Record<string, unknown>[] }[];
      };
      expect(detail.materials).toHaveLength(1);
      expect(detail.materials[0]!.role).toBe("part_of");
      expect(detail.materials[0]!.media).toEqual([
        expect.objectContaining({
          asset_id: videoId,
          media_type: "video",
          duration_ms: 15000,
          byte_size: 4,
          has_poster: false,
        }),
        expect.objectContaining({ asset_id: audioId, media_type: "audio", byte_size: 3 }),
      ]);
    }));

  it("動画・音声の原本を形式つきで返す。無い素材は 404、閲覧者にも返し、ログインなしには返さない", () =>
    withApi(async (ctx) => {
      const { videoId, audioId } = await approvedMedia(ctx);
      const video = await ctx.call("GET", `/assets/${videoId}/media`);
      expect(video.status).toBe(200);
      expect(video.headers.get("content-type")).toBe("video/mp4");
      expect(new Uint8Array(await video.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3, 4]));
      const audio = await ctx.call("GET", `/assets/${audioId}/media`);
      expect(audio.headers.get("content-type")).toBe("audio/mp4");
      const viewer = await tokenFor(
        await discordUser(ctx.c, "71717171-7171-4717-8717-717171717171", "viewer"),
      );
      expect((await ctx.call("GET", `/assets/${videoId}/media`, undefined, viewer)).status).toBe(
        200,
      );
      expect((await ctx.call("GET", `/assets/${videoId}/media`, undefined, null)).status).toBe(401);
      expect(
        (await ctx.call("GET", "/assets/00000000-0000-4000-8000-000000000000/media")).status,
      ).toBe(404);
      // 大きすぎるものは 413（保存先で開く）
      await ctx.c.query(
        "update public.asset_files set byte_size = 400 * 1024 * 1024 where asset_id = $1",
        [videoId],
      );
      expect((await ctx.call("GET", `/assets/${videoId}/media`)).status).toBe(413);
    }));
});

describe("動画の表紙の画像（決定記録 0057）", () => {
  it("承認すると原本の隣に variant = preview で残し、一覧の縮めた画像はそこから作る", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const put = async (index: number, name: string, bytes: Uint8Array, type: string) =>
        (await (
          await ctx.upload(
            `/files/staging?route=discord&ref=7101&index=${index}&name=${name}`,
            bytes,
            type,
          )
        ).json()) as StagedFile;
      const video = await put(1, "video.mp4", new TextEncoder().encode("架空の動画"), "video/mp4");
      const poster = await put(2, "poster.jpg", await picture(1280, 720), "image/jpeg");
      const created = await ctx.call("POST", "/intake", {
        channel_key: "sns:test_account",
        external_id: "7101",
        route: "discord",
        captured_at: "2026-10-12T21:35:00+09:00",
        staged_files: [video, poster],
        draft: {
          version: 1,
          post: { published_at: "2026-10-12T21:30:00+09:00", classification: "public" },
          assets: [
            {
              ref: "v1",
              media_type: "video",
              sha256: video.sha256,
              attributes: { poster_sha256: poster.sha256 },
            },
          ],
          links: [
            { from: "post", to_type: "entity", to_id: d.person, role: "author", origin: "rule" },
          ],
        },
      });
      const { id } = (await created.json()) as { id: string };
      const approved = await ctx.call("POST", `/intake/${id}/approve`, {});
      const body = (await approved.json()) as {
        files: unknown;
        assetIds: Record<string, string>;
      };
      expect(body.files).toEqual({ stored: 2, duplicates: 0, failed: [] });
      expect(ctx.files.pathOf(video.storage_key)).toBe(
        "sns/test_account/2026-10/20261012-2130_7101_01.mp4",
      );
      expect(ctx.files.pathOf(poster.storage_key)).toBe(
        "sns/test_account/2026-10/20261012-2130_7101_01_poster.jpg",
      );
      const assetId = body.assetIds["v1"]!;
      const { rows } = await ctx.c.query(
        "select variant from public.asset_files where asset_id = $1 order by variant",
        [assetId],
      );
      expect(rows.map((r) => (r as { variant: string }).variant)).toEqual(["original", "preview"]);

      const thumb = await ctx.call("GET", `/assets/${assetId}/thumbnail`);
      expect(thumb.status).toBe(200);
      const meta = await sharp(Buffer.from(await thumb.arrayBuffer())).metadata();
      expect([meta.width, meta.height]).toEqual([THUMBNAIL_EDGE, 270]);
    }));
});

/** 期限つきの URL を作れる置き場の代わり（R2 の代わり。決定記録 0086）。中身はメモリに持つ */
class SigningStore implements FileStore {
  readonly provider = "r2";
  readonly inner = new MemoryFileStore();
  readonly removed: string[] = [];
  put(folder: FolderPath, name: string, bytes: Uint8Array, contentType: string) {
    return this.inner.put(folder, name, bytes, contentType);
  }
  move(key: string, folder: FolderPath, name: string) {
    return this.inner.move(key, folder, name);
  }
  get(key: string) {
    return this.inner.get(key);
  }
  remove(key: string) {
    this.removed.push(key);
    return this.inner.remove(key);
  }
  trash(key: string) {
    return this.inner.trash(key);
  }
  locate(key: string) {
    return this.inner.locate(key);
  }
  presignGet(key: string, expiresSeconds: number, at: Date = new Date()): string {
    return `https://r2.example.test/${key}?expires=${expiresSeconds}&at=${at.toISOString()}`;
  }
}

describe("縮めた画像を R2 から配る（決定記録 0086）", () => {
  it("まだ無ければ原本から作って R2 に置き、期限つきの URL を返す。2 回目は作らずに URL だけ返す", async () => {
    const r2 = new SigningStore();
    await withApi(
      async (ctx) => {
        const assetId = await approvedImage(ctx, await picture(1600, 1200));
        const first = await ctx.call("GET", `/assets/${assetId}/thumbnail-url`);
        expect(first.status).toBe(200);
        const body = (await first.json()) as { url: string; expires_at: string };
        const { rows } = await ctx.c.query(
          "select provider, storage_key from public.asset_files where asset_id = $1 and variant = 'thumbnail'",
          [assetId],
        );
        expect(rows).toHaveLength(1);
        const row = rows[0] as { provider: string; storage_key: string };
        expect(row.provider).toBe("r2");
        expect(body.url.startsWith(`https://r2.example.test/${row.storage_key}?`)).toBe(true);
        expect(Date.parse(body.expires_at)).toBeGreaterThan(Date.now());
        // 原本の置き場には縮めた画像を置かない
        expect(ctx.files.files.size).toBe(1);
        const meta = await sharp(Buffer.from(await r2.get(row.storage_key))).metadata();
        expect([meta.width, meta.format]).toEqual([THUMBNAIL_EDGE, "webp"]);

        const second = await ctx.call("GET", `/assets/${assetId}/thumbnail-url`);
        expect(((await second.json()) as { url: string }).url).toBe(body.url);
        expect(r2.inner.files.size).toBe(1);
      },
      { thumbnailFiles: r2 },
    );
  });

  it("返す範囲はログインした利用者だけ。無い素材は 404", async () => {
    await withApi(
      async (ctx) => {
        const assetId = await approvedImage(ctx, await picture(800, 600));
        const viewer = await tokenFor(
          await discordUser(ctx.c, "88888888-8888-4888-8888-888888888888", "viewer"),
        );
        expect(
          (await ctx.call("GET", `/assets/${assetId}/thumbnail-url`, undefined, viewer)).status,
        ).toBe(200);
        expect(
          (await ctx.call("GET", `/assets/${assetId}/thumbnail-url`, undefined, null)).status,
        ).toBe(401);
        expect(
          (await ctx.call("GET", "/assets/00000000-0000-4000-8000-000000000000/thumbnail-url"))
            .status,
        ).toBe(404);
      },
      { thumbnailFiles: new SigningStore() },
    );
  });

  it("置き場が URL を作れないとき（Drive・手元）は 501 を返し、閲覧サイトは /thumbnail を読む", () =>
    withApi(async (ctx) => {
      const assetId = await approvedImage(ctx, await picture(800, 600));
      expect((await ctx.call("GET", `/assets/${assetId}/thumbnail-url`)).status).toBe(501);
      expect((await ctx.call("GET", `/assets/${assetId}/thumbnail`)).status).toBe(200);
    }));

  it("素材を外すと、R2 の縮めた画像も消す", async () => {
    const r2 = new SigningStore();
    await withApi(
      async (ctx) => {
        const assetId = await approvedImage(ctx, await picture(800, 600));
        await ctx.call("GET", `/assets/${assetId}/thumbnail-url`);
        expect(r2.inner.files.size).toBe(1);
        const worker = await tokenFor(
          await discordUser(ctx.c, "77777777-7777-4777-8777-777777777777", "worker"),
        );
        const removed = await ctx.call("POST", `/assets/${assetId}/remove`, {}, worker);
        expect(removed.status).toBe(200);
        expect(r2.removed).toHaveLength(1);
        expect(r2.inner.files.size).toBe(0);
      },
      { thumbnailFiles: r2 },
    );
  });
});

describe("縮めた画像の URL の署名の時刻", () => {
  it("30 分の刻みの中では同じ時刻で署名し、期限は刻みの始まりから 2 時間", () => {
    const store = new SigningStore();
    const a = signedThumbnailUrl(store, "k", Date.parse("2026-12-01T09:31:00Z"));
    const b = signedThumbnailUrl(store, "k", Date.parse("2026-12-01T09:59:59Z"));
    expect(a.url).toBe(b.url);
    expect(a.url).toContain("at=2026-12-01T09:30:00.000Z");
    expect(a.expiresAt.toISOString()).toBe("2026-12-01T11:30:00.000Z");
    const c = signedThumbnailUrl(store, "k", Date.parse("2026-12-01T10:00:00Z"));
    expect(c.url).not.toBe(a.url);
  });
});
