// 紐付け: 出来事の付いていない画像を出来事に付ける（設計書 決定記録 0092）。データはすべて架空
import { seed } from "@aletheia/db/testing/fixtures";
import { describe, expect, it } from "vitest";
import { normalizeName, scoreCandidates } from "../src/linking.ts";
import { type Ctx, discordUser, tokenFor, withApi } from "./helpers.ts";

type Seed = Awaited<ReturnType<typeof seed>>;

async function worker(ctx: Ctx): Promise<string> {
  return tokenFor(await discordUser(ctx.c, "44444444-4444-4444-8444-444444444444", "worker"));
}

async function one<T extends Record<string, unknown>>(
  ctx: Ctx,
  query: string,
  values: unknown[] = [],
): Promise<T> {
  const { rows } = await ctx.c.query<T>(query, values);
  return rows[0] as T;
}

/**
 * 蓄積対象の人物が書いたブログの記事 1 件（画像 3 枚。原本あり）と、出来事 3 つ
 * - 公演「架空の冬のライブ」の日程 2 つ（1 日目は別名「冬ライブ」）と、本人が出ていない公演
 * - 3 か月より前の出来事
 */
async function setup(ctx: Ctx) {
  const d: Seed = await seed(ctx.c);
  await ctx.c.query(
    `update public.entities set attributes = attributes || '{"archive_subject": true}' where id = $1`,
    [d.person],
  );
  const post = await one<{ id: string }>(
    ctx,
    `insert into public.posts (channel_id, external_id, title, published_at, classification)
     values ($1, 'link-1', '架空の記事', '2026-12-18T12:00:00+09:00', 'public') returning id`,
    [d.freeChannel],
  );
  await ctx.c.query(
    `insert into public.links (from_type, from_id, to_type, to_id, role, classification)
     values ('post', $1, 'entity', $2, 'author', 'public')`,
    [post.id, d.person],
  );
  const text = await one<{ id: string }>(
    ctx,
    `insert into public.assets (post_id, position, media_type, classification)
     values ($1, 0, 'text', 'public') returning id`,
    [post.id],
  );
  await ctx.c.query(
    `insert into public.asset_texts (asset_id, text_type, content, classification)
     values ($1, 'body', 'この前の冬ライブの楽屋で撮った写真です', 'public')`,
    [text.id],
  );
  const images: string[] = [];
  for (const n of [1, 2, 3]) {
    const sha = String(n).repeat(64);
    const a = await one<{ id: string }>(
      ctx,
      `insert into public.assets (post_id, position, media_type, sha256, classification)
       values ($1, $2, 'image', $3, 'public') returning id`,
      [post.id, n, sha],
    );
    await ctx.c.query(
      `insert into public.asset_files (asset_id, variant, provider, storage_key, sha256, byte_size)
       values ($1, 'original', 'local', $2, $3, 10)`,
      [a.id, `k${n}`, sha],
    );
    images.push(a.id);
  }
  const tour = await one<{ id: string }>(
    ctx,
    `insert into public.events (kind, title, starts_on, ends_on, date_precision, classification)
     values ('live', '架空の冬のライブ', '2026-12-09', '2026-12-10', 'day', 'public') returning id`,
  );
  const day1 = await one<{ id: string }>(
    ctx,
    `insert into public.events (kind, title, parent_id, starts_on, date_precision, attributes, classification)
     values ('performance', '架空の冬のライブ 1 日目', $1, '2026-12-09', 'day',
       '{"aliases": ["冬ライブ"]}', 'public') returning id`,
    [tour.id],
  );
  const day2 = await one<{ id: string }>(
    ctx,
    `insert into public.events (kind, title, parent_id, starts_on, date_precision, classification)
     values ('performance', '架空の冬のライブ 2 日目', $1, '2026-12-10', 'day', 'public') returning id`,
    [tour.id],
  );
  const absent = await one<{ id: string }>(
    ctx,
    `insert into public.events (kind, title, starts_on, date_precision, classification)
     values ('event', '架空の握手会', '2026-12-14', 'day', 'public') returning id`,
  );
  await ctx.c.query(
    `insert into public.event_participants (event_id, entity_id, role, status, classification)
     values ($1, $2, 'performer', 'not_appearing', 'public')`,
    [absent.id, d.person],
  );
  const announcement = await one<{ id: string }>(
    ctx,
    `insert into public.events (kind, title, starts_on, date_precision, classification)
     values ('announcement', '架空の冬のライブの発表', '2026-12-01', 'day', 'public') returning id`,
  );
  const old = await one<{ id: string }>(
    ctx,
    `insert into public.events (kind, title, starts_on, date_precision, classification)
     values ('event', '架空の夏の会', '2026-08-01', 'day', 'public') returning id`,
  );
  return {
    d,
    post: post.id,
    images,
    tour: tour.id,
    day1: day1.id,
    day2: day2.id,
    absent: absent.id,
    old: old.id,
    announcement: announcement.id,
  };
}

interface ListItem {
  post_id: string;
  images_total: number;
  images_remaining: number;
  best: { event: { id: string }; strong: boolean } | null;
}
interface List {
  total: number;
  counts: { todo: number; done: number };
  items: ListItem[];
  events: { id: string; count: number }[];
}
interface Card {
  images: { asset_id: string; events: { id: string }[]; decision: string | null }[];
  candidates: {
    event: { id: string };
    strong: boolean;
    reasons: { kind: string; text: string }[];
    used_in_post: boolean;
    schedules: {
      event: { id: string };
      reasons: { kind: string; text: string }[];
      used_in_post: boolean;
      best: boolean;
    }[];
  }[];
}

const list = async (ctx: Ctx, token: string, query = "") =>
  (await (await ctx.call("GET", `/linking${query}`, undefined, token)).json()) as List;
const card = async (ctx: Ctx, token: string, post: string) =>
  (await (await ctx.call("GET", `/linking/posts/${post}`, undefined, token)).json()) as Card;

describe("紐付けの一覧と候補", () => {
  it("本人の記事の、出来事の付いていない画像を出し、別名が本文にある日程のまとまりを 1 行にして候補の 1 位にする", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const token = await worker(ctx);
      const l = await list(ctx, token);
      expect(l.counts.todo).toBe(1);
      expect(l.items[0]).toMatchObject({ post_id: s.post, images_total: 3, images_remaining: 3 });
      expect(l.items[0]?.best).toMatchObject({ event: { id: s.tour }, strong: true });

      const c = await card(ctx, token, s.post);
      const ids = c.candidates.map((x) => x.event.id);
      // まとまりの行の中に、日程を日付の順に並べ、手がかりのある日程に印を付ける（決定記録 0094）
      expect(ids[0]).toBe(s.tour);
      expect(c.candidates[0]?.reasons.map((r) => r.text)).toContain("本文に「冬ライブ」");
      expect(c.candidates[0]?.schedules.map((d) => [d.event.id, d.best])).toEqual([
        [s.day1, true],
        [s.day2, false],
      ]);
      // 日程は単独の行にしない。本人が出ていない出来事・3 か月より前の出来事・公式発表は候補にしない
      expect(ids).not.toContain(s.day1);
      expect(ids).not.toContain(s.day2);
      expect(ids).not.toContain(s.absent);
      expect(ids).not.toContain(s.old);
      expect(ids).not.toContain(s.announcement);

      const menu = (await (await ctx.call("GET", "/intake/counts", undefined, token)).json()) as {
        linking: number;
      };
      expect(menu.linking).toBe(3);
    }));

  it("画像ごとに出来事を付け、1 枚に複数の出来事を付けられる。出来事の画面にはその画像だけが出る", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const token = await worker(ctx);
      const [first, second] = s.images;
      const link = (assetIds: string[], eventId: string) =>
        ctx.call("POST", "/linking/link", { asset_ids: assetIds, event_id: eventId }, token);
      expect((await link([first!, second!], s.day1)).status).toBe(201);
      expect((await link([second!], s.absent)).status).toBe(201);

      const c = await card(ctx, token, s.post);
      const eventsOf = (n: number) => (c.images[n]?.events.map((e) => e.id) ?? []).sort();
      expect(eventsOf(0)).toEqual([s.day1]);
      expect(eventsOf(1)).toEqual([s.day1, s.absent].sort());
      expect(eventsOf(2)).toEqual([]);
      const row = c.candidates.find((x) => x.event.id === s.tour);
      expect(row?.used_in_post).toBe(true);
      expect(row?.schedules.find((d) => d.event.id === s.day1)?.used_in_post).toBe(true);
      expect((await list(ctx, token)).items[0]?.images_remaining).toBe(1);

      const detail = (await (
        await ctx.call("GET", `/events/${s.day1}`, undefined, token)
      ).json()) as {
        materials: { post_id: string; images: { asset_id: string }[] }[];
      };
      expect(
        detail.materials.find((m) => m.post_id === s.post)?.images.map((i) => i.asset_id),
      ).toEqual([first, second]);

      // 外すと、その出来事だけが外れる
      expect(
        (await ctx.call("POST", "/linking/unlink", { asset_id: second, event_id: s.absent }, token))
          .status,
      ).toBe(200);
      const after = await card(ctx, token, s.post);
      expect(after.images[1]?.events.map((e) => e.id)).toEqual([s.day1]);

      // どの日か分からない画像は、まとまり全体に付けられる。まとまりの画面にその画像だけが出る
      const third = s.images[2]!;
      expect((await link([third], s.tour)).status).toBe(201);
      const tour = (await (
        await ctx.call("GET", `/events/${s.tour}`, undefined, token)
      ).json()) as {
        materials: { post_id: string; images: { asset_id: string }[] }[];
      };
      expect(
        tour.materials.find((m) => m.post_id === s.post)?.images.map((i) => i.asset_id),
      ).toEqual([third]);
    }));

  it("「関係ない」にした画像は一覧から外れ、取り消すと戻る。全部答えた記事は済みに移る", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const token = await worker(ctx);
      const [first, second, third] = s.images;
      await ctx.call(
        "POST",
        "/linking/link",
        { asset_ids: [first, second], event_id: s.day1 },
        token,
      );
      expect(
        (await ctx.call("POST", "/linking/unrelated", { asset_ids: [third] }, token)).status,
      ).toBe(200);
      const l = await list(ctx, token);
      expect(l.counts).toEqual({ todo: 0, done: 1 });
      expect((await list(ctx, token, "?tab=done")).items.map((i) => i.post_id)).toEqual([s.post]);
      const decided = await one<{ state: string }>(
        ctx,
        "select state from public.coverage_candidates where asset_id = $1 and kind = 'orphan_asset'",
        [third],
      );
      expect(decided.state).toBe("out_of_scope");

      // 出来事の付いている画像は「関係ない」にできない
      expect(
        (await ctx.call("POST", "/linking/unrelated", { asset_ids: [first] }, token)).status,
      ).toBe(409);

      await ctx.call("POST", "/linking/undo", { asset_id: third }, token);
      expect((await list(ctx, token)).counts).toEqual({ todo: 1, done: 0 });
    }));

  it("新しい出来事を作って付けると、記録漏れの発見として残る", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const token = await worker(ctx);
      const created = await one<{ id: string }>(
        ctx,
        `insert into public.events (kind, title, starts_on, date_precision, classification)
         values ('event', '架空の撮影会', '2026-12-16', 'day', 'public') returning id`,
      );
      await ctx.call(
        "POST",
        "/linking/link",
        { asset_ids: [s.images[2]], event_id: created.id, created: true },
        token,
      );
      const row = await one<{ state: string; event_id: string }>(
        ctx,
        "select state, event_id from public.coverage_candidates where asset_id = $1",
        [s.images[2]],
      );
      expect(row).toEqual({ state: "event_created", event_id: created.id });
    }));

  it("同じ中身の画像は、付けると一緒に付く。記事ごと出来事に付いている記事は対象にしない", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const token = await worker(ctx);
      // 別の記事に、同じ中身の画像（記事ごと出来事に付いている）
      const other = await one<{ id: string }>(
        ctx,
        `insert into public.posts (channel_id, external_id, published_at, classification)
         values ($1, 'link-2', '2026-12-17T12:00:00+09:00', 'public') returning id`,
        [s.d.freeChannel],
      );
      const copy = await one<{ id: string }>(
        ctx,
        `insert into public.assets (post_id, position, media_type, sha256, file_policy, classification)
         values ($1, 1, 'image', $2, 'reference_only', 'public') returning id`,
        [other.id, "1".repeat(64)],
      );
      await ctx.c.query(
        `insert into public.links (from_type, from_id, to_type, to_id, role, classification)
         values ('post', $1, 'entity', $2, 'author', 'public'),
                ('post', $1, 'event', $3, 'about', 'public')`,
        [other.id, s.d.person, s.day1],
      );
      const l = await list(ctx, token);
      expect(l.items.map((i) => i.post_id)).toEqual([s.post]);
      // 同じ画像がその出来事に付いている、という手がかり
      const c = await card(ctx, token, s.post);
      const row = c.candidates.find((x) => x.event.id === s.tour);
      expect(row?.reasons.map((r) => r.kind)).toContain("same_image");
      expect(
        row?.schedules.find((d) => d.event.id === s.day1)?.reasons.map((r) => r.kind),
      ).toContain("same_image");

      await ctx.call(
        "POST",
        "/linking/link",
        { asset_ids: [s.images[0]], event_id: s.absent },
        token,
      );
      const copied = await one<{ n: string }>(
        ctx,
        `select count(*) as n from public.links
         where from_type = 'asset' and from_id = $1 and to_id = $2`,
        [copy.id, s.absent],
      );
      expect(Number(copied.n)).toBe(1);
    }));

  it("候補の出来事に代表の写真を添える。出来事の画面から開くと、その出来事（まとまり・日程）の候補で絞れる", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const token = await worker(ctx);
      /** 別の記事の画像（原本あり）を、出来事に付ける */
      const photo = async (n: string, eventId: string, from: "post" | "asset") => {
        const post = await one<{ id: string }>(
          ctx,
          `insert into public.posts (channel_id, external_id, published_at, classification)
           values ($1, $2, '2026-12-10T12:00:00+09:00', 'public') returning id`,
          [s.d.freeChannel, `cover-${n}`],
        );
        const a = await one<{ id: string }>(
          ctx,
          `insert into public.assets (post_id, position, media_type, sha256, classification)
           values ($1, 1, 'image', $2, 'public') returning id`,
          [post.id, n.repeat(64)],
        );
        await ctx.c.query(
          `insert into public.asset_files (asset_id, variant, provider, storage_key, sha256, byte_size)
           values ($1, 'original', 'local', $2, $3, 10)`,
          [a.id, `cover-${n}`, n.repeat(64)],
        );
        await ctx.c.query(
          `insert into public.links (from_type, from_id, to_type, to_id, role, classification)
           values ($1, $2, 'event', $3, 'about', 'public')`,
          [from, from === "post" ? post.id : a.id, eventId],
        );
        return a.id;
      };
      const coverOf = async (eventId: string) => {
        const c = (await (
          await ctx.call("GET", `/linking/posts/${s.post}`, undefined, token)
        ).json()) as {
          candidates: { event: { id: string }; cover_file_asset_id: string | null }[];
        };
        return c.candidates.find((x) => x.event.id === eventId)?.cover_file_asset_id;
      };

      expect(await coverOf(s.tour)).toBeNull();
      // まとまりに写真が無ければ、日程に付いている写真
      const dayPhoto = await photo("b", s.day1, "asset");
      expect(await coverOf(s.tour)).toBe(dayPhoto);
      // 開いている記事の画像は使わない
      await ctx.call(
        "POST",
        "/linking/link",
        { asset_ids: [s.images[0]], event_id: s.tour },
        token,
      );
      expect(await coverOf(s.tour)).toBe(dayPhoto);
      // まとまりそのものに付いている写真を先にする
      const tourPhoto = await photo("a", s.tour, "post");
      expect(await coverOf(s.tour)).toBe(tourPhoto);

      // 出来事の画面から開く: まとまりを選ぶと、日程が候補の記事が出る。選択肢にまとまりも出る
      const byTour = await list(ctx, token, `?event_id=${s.tour}`);
      expect(byTour.items.map((i) => i.post_id)).toEqual([s.post]);
      expect(byTour.events.find((e) => e.id === s.tour)?.count).toBe(1);
      // 日程を選ぶと、その日程を含む行が候補の記事が出る。日程は行ではないので、選択肢に足す
      const byDay = await list(ctx, token, `?event_id=${s.day1}`);
      expect(byDay.items.map((i) => i.post_id)).toEqual([s.post]);
      expect(byDay.events.find((e) => e.id === s.day1)?.count).toBe(1);
      // 候補に出ない出来事でも、選択肢には出す（記事は 0 件）
      const byOld = await list(ctx, token, `?event_id=${s.old}`);
      expect(byOld.total).toBe(0);
      expect(byOld.events.find((e) => e.id === s.old)?.count).toBe(0);
    }));

  it("閲覧者は使えない", () =>
    withApi(async (ctx) => {
      await setup(ctx);
      const viewer = await tokenFor(
        await discordUser(ctx.c, "55555555-5555-4555-8555-555555555555", "viewer"),
      );
      expect((await ctx.call("GET", "/linking", undefined, viewer)).status).toBe(403);
    }));
});

describe("候補の点の付け方", () => {
  const event = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    title: null,
    kind: "event",
    starts_on: "2026-12-10",
    ends_on: null,
    date_precision: "day",
    parent_id: null,
    parent_title: null,
    part: null,
    aliases: null,
    parent_aliases: null,
    venue_names: null,
    work_names: null,
    song_names: null,
    people: null,
    subject_status: null,
    status_event_id: id,
    is_schedule: false,
    is_group: false,
    ...extra,
  });
  const base = {
    post: { published_on: "2026-12-18", text: "今日も ありがとう" },
    images: [{ asset_id: "a", sha256: null, phash: "ffffffffffffffff" }],
    people: new Map([["a", ["m1"]]]),
    linked: [],
    used: new Set<string>(),
  };

  it("名前の正規化は、データベースと同じく NFKC・小文字・空白の除去", () => {
    expect(normalizeName("Ｈｉｎａ くり　２０２６")).toBe("hinaくり2026");
  });

  it("曲名・写っている人・見た目の近い画像を手がかりにし、強い手がかりのあるものを上にする", () => {
    const scored = scoreCandidates(
      {
        ...base,
        post: { ...base.post, text: "架空の歌 をうたったよ" },
        linked: [{ sha256: null, phash: "fffffffffffffff0", event_id: "near" }],
      },
      [
        event("song", { song_names: ["架空の歌"], starts_on: "2026-12-17" }),
        event("people", { people: ["m1"], starts_on: "2026-12-16" }),
        event("near", { starts_on: "2026-11-01" }),
        event("later", { starts_on: "2026-12-25" }),
      ],
    );
    expect(scored.map((s) => s.event.id)).toEqual(["near", "song", "people"]);
    expect(scored[0]?.strong).toBe(true);
    expect(scored.find((s) => s.event.id === "song")?.reasons.map((r) => r.kind)).toContain("song");
  });

  it("日程を持つまとまりは 1 行にまとめ、期間に入る日程を中に並べる。期間に入る日程が無いまとまりは出さない", () => {
    const schedule = (id: string, parent: string, starts_on: string) =>
      event(id, { parent_id: parent, is_schedule: true, starts_on, status_event_id: parent });
    const scored = scoreCandidates({ ...base, used: new Set(["d1"]) }, [
      event("tour", { is_group: true, starts_on: "2026-12-09", ends_on: "2026-12-17" }),
      schedule("d1", "tour", "2026-12-09"),
      schedule("d2", "tour", "2026-12-17"),
      event("old-tour", { is_group: true, starts_on: "2026-08-01", date_precision: "month" }),
      schedule("d3", "old-tour", "2026-08-01"),
      event("other", { starts_on: "2026-12-15" }),
    ]);
    expect(scored.map((s) => s.event.id)).toEqual(["tour", "other"]);
    const tour = scored[0];
    // 中の日程は日付の順。いちばん当てはまりそうな日程（この記事でもう付けた d1）に印
    expect(tour?.schedules.map((d) => [d.event.id, d.best])).toEqual([
      ["d1", true],
      ["d2", false],
    ]);
    expect(tour?.used_in_post).toBe(true);
    // 行の日付の手がかりは、印の付いた日程のもの（d2 の「投稿の前日」は日程のボタンに出す）
    expect(tour?.reasons.map((r) => r.text)).toEqual(["この記事でもう付けた"]);
    expect(tour?.schedules[1]?.reasons.map((r) => r.text)).toEqual(["投稿の前日"]);
    expect(tour?.status_event_id).toBe("tour");
  });
});
