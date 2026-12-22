// 画像を渡して探す（逆引き 段階 1。Issue #226）。画像はテストの中で作る架空のもの
import { seed } from "@aletheia/db/testing/fixtures";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { imageHash } from "../src/image-hash.ts";
import { type Ctx, discordUser, SERVICE_TOKEN, tokenFor, withApi } from "./helpers.ts";

/** 左上が明るく右下が暗い図形の画像（size の大きさ、format の形式） */
async function picture(size: number, format: "png" | "jpeg", quality = 90): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${Math.round(size * 0.75)}" viewBox="0 0 400 300">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#111"/></linearGradient></defs>
    <rect width="400" height="300" fill="url(#g)"/>
    <circle cx="120" cy="200" r="70" fill="#333"/><rect x="250" y="40" width="110" height="90" fill="#eee"/>
  </svg>`;
  const image = sharp(Buffer.from(svg));
  return new Uint8Array(
    await (format === "png" ? image.png() : image.jpeg({ quality })).toBuffer(),
  );
}

/** まったく違う模様の画像 */
async function otherPicture(): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">
    <rect width="400" height="300" fill="#000"/>
    <rect x="0" y="0" width="100" height="300" fill="#fff"/><rect x="200" y="0" width="100" height="300" fill="#fff"/>
    <rect x="0" y="0" width="400" height="60" fill="#888"/><rect x="0" y="180" width="400" height="60" fill="#ccc"/>
  </svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

async function one(ctx: Ctx, query: string, values: unknown[] = []): Promise<string> {
  const { rows } = await ctx.c.query<{ id: string }>(query, values);
  return rows[0]!.id;
}

/** 保存済みの画像 1 枚（投稿は公演の日程に、画像は公演そのものに紐付く） */
async function setup(ctx: Ctx) {
  const d = await seed(ctx.c);
  const hash = (await imageHash(await picture(800, "png")))!;
  const post = await one(
    ctx,
    `insert into public.posts (channel_id, external_id, title, published_at, classification)
     values ($1, 'lookup-1', '架空の楽屋の写真', '2026-12-10T21:00:00+09:00', 'public') returning id`,
    [d.freeChannel],
  );
  const asset = await one(
    ctx,
    `insert into public.assets (post_id, position, media_type, sha256, phash, width, height,
       classification)
     values ($1, 1, 'image', $2, $3, 800, 600, 'public') returning id`,
    [post, "a".repeat(64), hash.phash],
  );
  const tour = await one(
    ctx,
    `insert into public.events (kind, title, starts_on, date_precision, classification)
     values ('live', '架空の冬の公演', '2026-12-09', 'day', 'public') returning id`,
  );
  const day2 = await one(
    ctx,
    `insert into public.events (kind, title, parent_id, starts_on, date_precision, classification)
     values ('performance', '2 日目', $1, '2026-12-10', 'day', 'public') returning id`,
    [tour],
  );
  await ctx.c.query(
    `insert into public.links (from_type, from_id, to_type, to_id, role, classification)
     values ('post', $1, 'event', $2, 'about', 'public'), ('asset', $3, 'event', $4, 'about', 'public')`,
    [post, day2, asset, tour],
  );
  return { d, post, asset, tour, day2 };
}

function lookup(ctx: Ctx, bytes: Uint8Array, token: string | null = SERVICE_TOKEN) {
  return ctx.app.request("/images/lookup", {
    method: "POST",
    headers: {
      "content-type": "image/jpeg",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: bytes,
  });
}

interface Body {
  phash: string;
  matches: {
    asset_id: string;
    distance: number;
    post_id: string | null;
    post_title: string | null;
    published_at: string | null;
    events: { id: string; title: string; parent_title: string | null }[];
  }[];
}

describe("画像を渡して探す", () => {
  it("縮めて圧縮し直した画像を渡すと、保存済みの画像と投稿・出来事が見つかる", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const res = await lookup(ctx, await picture(240, "jpeg", 40));
      expect(res.status).toBe(200);
      const body = (await res.json()) as Body;
      expect(body.matches).toHaveLength(1);
      const [m] = body.matches;
      expect(m).toMatchObject({
        asset_id: s.asset,
        post_id: s.post,
        post_title: "架空の楽屋の写真",
      });
      expect(m!.distance).toBeLessThanOrEqual(10);
      expect(m!.events.map((e) => e.title).sort()).toEqual(["2 日目", "架空の冬の公演"]);
      expect(m!.events.find((e) => e.title === "2 日目")?.parent_title).toBe("架空の冬の公演");
    }));

  it("似た画像が無ければ空で返し、渡した画像は保存しない", () =>
    withApi(async (ctx) => {
      await setup(ctx);
      const before = await ctx.c.query<{ n: string }>("select count(*) as n from public.assets");
      const res = await lookup(ctx, await otherPicture());
      expect(res.status).toBe(200);
      expect(((await res.json()) as Body).matches).toEqual([]);
      const after = await ctx.c.query<{ n: string }>("select count(*) as n from public.assets");
      expect(after.rows[0]?.n).toBe(before.rows[0]?.n);
      expect(ctx.files.files.size).toBe(0);
    }));

  it("画像として読めないもの・空のものは断る", () =>
    withApi(async (ctx) => {
      await setup(ctx);
      expect((await lookup(ctx, new TextEncoder().encode("not an image"))).status).toBe(400);
      expect((await lookup(ctx, new Uint8Array())).status).toBe(400);
    }));

  it("閲覧者も使える（中身を変えない POST）。ほかの POST は閲覧者に断ったまま。ログインが無ければ断る", () =>
    withApi(async (ctx) => {
      await setup(ctx);
      const viewer = await tokenFor(
        await discordUser(ctx.c, "77777777-7777-4777-8777-777777777777", "viewer"),
      );
      expect((await lookup(ctx, await picture(240, "jpeg"), viewer)).status).toBe(200);
      const write = await ctx.call("POST", "/intake/no-mention", { ids: [] }, viewer);
      expect(write.status).toBe(403);
      expect((await lookup(ctx, await picture(240, "jpeg"), null)).status).toBe(401);
    }));
});
