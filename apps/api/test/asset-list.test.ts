// 素材の一覧（素材の画面。Issue #221）。データはすべて架空
import { seed } from "@aletheia/db/testing/fixtures";
import { describe, expect, it } from "vitest";
import { type Ctx, discordUser, tokenFor, withApi } from "./helpers.ts";

type Seed = Awaited<ReturnType<typeof seed>>;

async function one<T extends Record<string, unknown>>(
  ctx: Ctx,
  query: string,
  values: unknown[] = [],
): Promise<T> {
  const { rows } = await ctx.c.query<T>(query, values);
  return rows[0] as T;
}

/**
 * 投稿 5 件（素材の画像 6 枚・動画 1 本）と、公演のまとまり・日程
 * - A: 2025-08-10（画像 2 枚と動画。2 枚目だけ公演そのものに紐付け）
 * - B: 2025-08-31（有料の情報源。試験 花子が写り、試験 次郎が撮影）
 * - C: 2025-09-01 08:00 JST（UTC では 8 月 31 日。投稿ごと公演の 1 日目に紐付け）
 * - D: 2025 年（年だけの日付）
 * - E: 2025-08-20（記録だけの素材と本文。一覧には出さない）
 */
async function setup(ctx: Ctx) {
  const d: Seed = await seed(ctx.c);
  let n = 0;
  const post = async (channel: string, when: { at?: string; date?: string; precision?: string }) =>
    (
      await one<{ id: string }>(
        ctx,
        `insert into public.posts (channel_id, external_id, title, published_at, published_date,
           published_date_precision, classification)
         values ($1, $2, $3, $4, $5, $6, 'public') returning id`,
        [
          channel,
          `list-${++n}`,
          `架空の投稿 ${n}`,
          when.at ?? null,
          when.date ?? null,
          when.precision ?? null,
        ],
      )
    ).id;
  const asset = async (
    postId: string,
    position: number,
    media: string,
    savedAt: string,
    options: { policy?: string; poster?: boolean } = {},
  ) => {
    const sha = `${String(position)}${postId.replace(/-/g, "")}`.padEnd(64, "0").slice(0, 64);
    const a = await one<{ id: string }>(
      ctx,
      `insert into public.assets (post_id, position, media_type, sha256, file_policy, created_at,
         attributes, classification)
       values ($1, $2, $3, $4, $5, $6, $7, 'public') returning id`,
      [
        postId,
        position,
        media,
        media === "text" ? null : sha,
        options.policy ?? "stored",
        savedAt,
        media === "image" ? { source_url: `https://example.com/${position}.jpg` } : {},
      ],
    );
    if (media !== "text" && (options.policy ?? "stored") === "stored") {
      await ctx.c.query(
        `insert into public.asset_files (asset_id, variant, provider, storage_key, sha256, byte_size)
         values ($1, 'original', 'local', $2, $3, 10)`,
        [a.id, `k-${a.id}`, sha],
      );
    }
    if (options.poster) {
      await ctx.c.query(
        `insert into public.asset_files (asset_id, variant, provider, storage_key, byte_size)
         values ($1, 'preview', 'local', $2, 5)`,
        [a.id, `p-${a.id}`],
      );
    }
    return a.id;
  };
  const link = (from: [string, string], to: [string, string], role: string) =>
    ctx.c.query(
      `insert into public.links (from_type, from_id, to_type, to_id, role, classification)
       values ($1, $2, $3, $4, $5, 'public')`,
      [from[0], from[1], to[0], to[1], role],
    );

  const tour = await one<{ id: string }>(
    ctx,
    `insert into public.events (kind, title, starts_on, ends_on, date_precision, classification)
     values ('live', '架空の夏のライブ', '2025-08-30', '2025-08-31', 'day', 'public') returning id`,
  );
  const day1 = await one<{ id: string }>(
    ctx,
    `insert into public.events (kind, title, parent_id, starts_on, date_precision, classification)
     values ('performance', '架空の夏のライブ 1 日目', $1, '2025-08-30', 'day', 'public') returning id`,
    [tour.id],
  );

  const a = await post(d.freeChannel, { at: "2025-08-10T21:00:00+09:00" });
  const a1 = await asset(a, 1, "image", "2026-01-05T00:00:00Z");
  const a2 = await asset(a, 2, "image", "2026-01-04T00:00:00Z");
  const video = await asset(a, 3, "video", "2026-01-03T00:00:00Z", { poster: true });
  await link(["asset", a2], ["event", tour.id], "about");

  const b = await post(d.paidChannel, { date: "2025-08-31", precision: "day" });
  const b1 = await asset(b, 1, "image", "2026-01-01T00:00:00Z");
  await link(["asset", b1], ["entity", d.person], "appears");
  await link(["asset", b1], ["entity", d.otherMember], "photographer");

  const cPost = await post(d.freeChannel, { at: "2025-09-01T08:00:00+09:00" });
  const c1 = await asset(cPost, 1, "image", "2026-01-02T00:00:00Z");
  await link(["post", cPost], ["event", day1.id], "about");

  const dPost = await post(d.freeChannel, { date: "2025-01-01", precision: "year" });
  const d1 = await asset(dPost, 1, "image", "2026-01-06T00:00:00Z");

  const e = await post(d.freeChannel, { at: "2025-08-20T12:00:00+09:00" });
  await asset(e, 1, "image", "2026-01-07T00:00:00Z", { policy: "reference_only" });
  await asset(e, 2, "text", "2026-01-07T00:00:00Z");

  return { d, tour: tour.id, day1: day1.id, a1, a2, video, b1, c1, d1 };
}

interface ListBody {
  items: {
    id: string;
    media_type: string;
    source_url: string | null;
    post_title: string | null;
    channel_name: string;
    original: { provider: string; storage_key: string; byte_size: number | null } | null;
    has_poster: boolean;
  }[];
  total: number;
}

async function list(ctx: Ctx, query = ""): Promise<ListBody> {
  const res = await ctx.call("GET", `/assets${query}`);
  expect(res.status).toBe(200);
  return (await res.json()) as ListBody;
}

const ids = (body: ListBody) => body.items.map((i) => i.id);

describe("素材の一覧", () => {
  it("既定は画像を投稿の新しい順（同じ投稿は投稿の中の順）に並べ、全部の件数を返す。記録だけの素材は出さない", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const body = await list(ctx);
      expect(ids(body)).toEqual([s.c1, s.b1, s.a1, s.a2, s.d1]);
      expect(body.total).toBe(5);
      const first = body.items.find((i) => i.id === s.a1)!;
      expect(first).toMatchObject({
        media_type: "image",
        source_url: "https://example.com/1.jpg",
        post_title: "架空の投稿 1",
        original: { provider: "local", byte_size: 10 },
      });

      expect(ids(await list(ctx, "?sort=published_asc"))).toEqual([s.d1, s.a1, s.a2, s.b1, s.c1]);
      expect(ids(await list(ctx, "?sort=saved_desc"))).toEqual([s.d1, s.a1, s.a2, s.c1, s.b1]);
      const page = await list(ctx, "?offset=1&limit=2");
      expect(ids(page)).toEqual([s.b1, s.a1]);
      expect(page.total).toBe(5);
    }));

  it("年月は投稿の JST の暦日で絞り、年だけの日付は月で絞ると出さない", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const august = await list(ctx, "?year=2025&month=8");
      expect(ids(august)).toEqual([s.b1, s.a1, s.a2]);
      expect(august.total).toBe(3);
      expect(ids(await list(ctx, "?year=2025&month=9"))).toEqual([s.c1]);
      expect((await list(ctx, "?year=2025")).total).toBe(5);
      expect((await list(ctx, "?year=2024")).total).toBe(0);
      const bad = await ctx.call("GET", "/assets?month=8");
      expect(bad.status).toBe(400);
    }));

  it("出来事で絞ると、日程に紐付いたものと、素材だけの紐付けを含める", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const tour = await list(ctx, `?event=${s.tour}`);
      expect(ids(tour)).toEqual([s.c1, s.a2]);
      expect(tour.total).toBe(2);
      expect(ids(await list(ctx, `?event=${s.day1}`))).toEqual([s.c1]);
    }));

  it("写っている人・撮影した人・情報源で絞れ、ほかの条件と重ねられる", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      expect(ids(await list(ctx, `?person=${s.d.person}`))).toEqual([s.b1]);
      expect(ids(await list(ctx, `?photographer=${s.d.otherMember}`))).toEqual([s.b1]);
      expect(ids(await list(ctx, `?photographer=${s.d.person}`))).toEqual([]);
      expect(ids(await list(ctx, `?channel=${s.d.paidChannel}`))).toEqual([s.b1]);
      expect(ids(await list(ctx, `?channel=${s.d.freeChannel}&year=2025&month=8`))).toEqual([
        s.a1,
        s.a2,
      ]);
    }));

  it("種類で絞る。すべては本文を除き、動画は表紙の画像の有無を返す", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const videos = await list(ctx, "?type=video");
      expect(ids(videos)).toEqual([s.video]);
      expect(videos.items[0]).toMatchObject({ has_poster: true, source_url: null });
      const all = await list(ctx, "?type=all");
      expect(all.total).toBe(6);
      expect(all.items.map((i) => i.media_type)).not.toContain("text");
    }));

  it("閲覧者も読める。ログインしていなければ断る", () =>
    withApi(async (ctx) => {
      await setup(ctx);
      const viewer = await tokenFor(
        await discordUser(ctx.c, "55555555-5555-4555-8555-555555555555", "viewer"),
      );
      expect((await ctx.call("GET", "/assets", undefined, viewer)).status).toBe(200);
      expect((await ctx.call("GET", "/assets", undefined, null)).status).toBe(401);
    }));
});

describe("素材の一覧の絞り込みの選択肢", () => {
  it("撮影した人と、素材のある年・月（年だけの日付は年にだけ）を返す", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const res = await ctx.call("GET", "/assets/options");
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        photographers: [{ id: s.d.otherMember, name: "試験 次郎" }],
        years: [{ year: 2025, months: [8, 9] }],
      });
      const video = await ctx.call("GET", "/assets/options?type=video");
      expect(await video.json()).toEqual({
        photographers: [],
        years: [{ year: 2025, months: [8] }],
      });
    }));
});
