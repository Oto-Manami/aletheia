// 名前で探す（検索の画面の上に出す、出来事・作品・人物・楽曲。Issue #220）。データはすべて架空
import { seed } from "@aletheia/db/testing/fixtures";
import { describe, expect, it } from "vitest";
import { type Ctx, discordUser, tokenFor, withApi } from "./helpers.ts";

interface Body {
  events: { items: { id: string; title: string; parent_title: string | null }[]; total: number };
  people: { items: { id: string; name: string }[]; total: number };
  works: { items: { id: string; name: string }[]; total: number };
  songs: { items: { id: string; name: string }[]; total: number };
}

async function names(ctx: Ctx, q: string): Promise<Body> {
  const res = await ctx.call("GET", `/search/names?q=${encodeURIComponent(q)}`);
  expect(res.status).toBe(200);
  return (await res.json()) as Body;
}

async function one(ctx: Ctx, query: string, values: unknown[] = []): Promise<string> {
  const { rows } = await ctx.c.query<{ id: string }>(query, values);
  return rows[0]!.id;
}

describe("名前で探す", () => {
  it("人物は名前・読み・別名で、全角・半角の違いをそろえて探す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      expect((await names(ctx, "花子")).people.items).toEqual([
        { id: d.person, name: "試験 花子" },
      ]);
      expect((await names(ctx, "はなちゃん")).people.items.map((p) => p.id)).toEqual([d.person]);
      expect((await names(ctx, "しけん")).people.items.map((p) => p.id)).toEqual([d.person]);
      // 半角のカタカナ・全角の英数字もそろえる
      expect((await names(ctx, "ﾗﾝｳｪｲ")).events.items.map((e) => e.title)).toEqual([
        "架空ランウェイ 2026",
      ]);
      expect((await names(ctx, "２０２６")).events.items.map((e) => e.title)).toContain(
        "架空ランウェイ 2026",
      );
    }));

  it("出来事は題名・作品の名前・別名で探し、日程にはまとまりの題名を添える。作品全体の出来事は出さない", () =>
    withApi(async (ctx) => {
      await seed(ctx.c);
      const work = await one(
        ctx,
        `insert into public.entities (type, subtype, canonical_name, classification)
         values ('work', 'radio_program', '架空の放送室', 'public') returning id`,
      );
      await ctx.c.query(
        `insert into public.events (kind, title, work_id, starts_on, date_precision, classification)
         values ('broadcast', '第 3 回', $1, '2026-11-01', 'day', 'public'),
                ('work_whole', '架空の放送室（全体）', $1, null, null, 'public')`,
        [work],
      );
      const tour = await one(
        ctx,
        `insert into public.events (kind, title, starts_on, date_precision, classification)
         values ('live', '架空の冬の公演', '2026-12-09', 'day', 'public') returning id`,
      );
      await ctx.c.query(
        `insert into public.events (kind, title, parent_id, starts_on, date_precision, attributes, classification)
         values ('performance', '1 日目', $1, '2026-12-09', 'day', '{"aliases": ["冬ライブ"]}', 'public')`,
        [tour],
      );

      const byWork = await names(ctx, "放送室");
      expect(byWork.events.items.map((e) => e.title)).toEqual(["第 3 回"]);
      expect(byWork.works.items.map((w) => w.name)).toEqual(["架空の放送室"]);
      const byAlias = await names(ctx, "冬ライブ");
      expect(byAlias.events.items).toEqual([
        expect.objectContaining({ title: "1 日目", parent_title: "架空の冬の公演" }),
      ]);
    }));

  it("楽曲は作品と分けて出し、種類ごとに 5 件までと全部の数を返す", () =>
    withApi(async (ctx) => {
      // 土台のデータに楽曲「架空の歌」がある。シングル（盤）も楽曲の側の種類なので、作品には出さない
      await seed(ctx.c);
      await ctx.c.query(
        `insert into public.entities (type, subtype, canonical_name, classification)
         values ('work', 'single', '架空の歌（盤）', 'public')`,
      );
      for (const n of [1, 2, 3, 4, 5, 6, 7]) {
        await ctx.c.query(
          `insert into public.events (kind, title, starts_on, date_precision, classification)
           values ('event', $1, $2, 'day', 'public')`,
          [`架空の歌の会 ${n}`, `2026-0${n}-01`],
        );
      }
      const body = await names(ctx, "架空の歌");
      expect(body.songs.items.map((s) => s.name)).toEqual(["架空の歌"]);
      expect(body.works.items).toEqual([]);
      expect(body.events.items).toHaveLength(5);
      expect(body.events.total).toBe(7);
      // 新しい順
      expect(body.events.items[0]?.title).toBe("架空の歌の会 7");
    }));

  it("閲覧者も使える。探す言葉が無ければ断る", () =>
    withApi(async (ctx) => {
      await seed(ctx.c);
      const viewer = await tokenFor(
        await discordUser(ctx.c, "66666666-6666-4666-8666-666666666666", "viewer"),
      );
      expect((await ctx.call("GET", "/search/names?q=花子", undefined, viewer)).status).toBe(200);
      expect((await ctx.call("GET", "/search/names?q=%20")).status).toBe(400);
      expect((await ctx.call("GET", "/search/names")).status).toBe(400);
    }));
});
