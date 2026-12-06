// 番組告知の下書きを作品の回に紐付け、レギュラーの作品の回が無ければ作る（設計書 決定記録 0090）。
// 作品・情報源・人物はすべて架空
import { describe, expect, it } from "vitest";
import { type Ctx, withApi } from "./helpers.ts";

async function id(ctx: Ctx, query: string, params: unknown[] = []): Promise<string> {
  return (await ctx.c.query<{ id: string }>(query, params)).rows[0]!.id;
}

async function setup(ctx: Ctx) {
  await ctx.c.query(
    `insert into public.entities (type, subtype, canonical_name, attributes, classification)
     values ('person', 'member', '試験 蓄積', '{"archive_subject": true}', 'public')`,
  );
  const regular = await id(
    ctx,
    `insert into public.entities (type, subtype, canonical_name, attributes, classification)
     values ('work', 'tv_program', '見本で会おう', '{"regular": true}', 'public') returning id`,
  );
  const more = await id(
    ctx,
    `insert into public.entities (type, subtype, canonical_name, aliases, attributes, classification)
     values ('work', 'tv_program', 'もっと！見本で会おう', '{もっと見本}', '{"regular": true}', 'public')
     returning id`,
  );
  const guest = await id(
    ctx,
    `insert into public.entities (type, subtype, canonical_name, classification)
     values ('work', 'tv_program', '見本の歌番組', 'public') returning id`,
  );
  await ctx.c.query(
    `insert into public.channels (key, name, kind, availability, item_unit, config, classification)
     values ('mihon_stream', '見本配信', 'video', 'free', 'post',
             '{"source_names": ["見本配信", "見本で会おう", "もっと！見本で会おう", "見本の歌番組"]}', 'public')`,
  );
  return { regular, more, guest };
}

const create = (
  ctx: Ctx,
  externalId: string,
  source: string,
  episodeTitle: string,
  rule = true,
  extra: Record<string, unknown> = {},
) =>
  ctx.call("POST", "/intake", {
    channel_key: "mihon_stream",
    external_id: externalId,
    route: "discord",
    route_ref: "1",
    captured_at: "2026-12-04T21:00:00+09:00",
    draft: {
      version: 1,
      post: { title: `${source} ${episodeTitle}`, classification: "public" },
      assets: [],
      links: [],
      context: {
        archive: "見本配信",
        archive_kind: "番組告知",
        source_name: source,
        episode_title: episodeTitle,
        ...(rule ? { broadcast_episode: true } : {}),
        ...extra,
      },
    },
    apply_rules: true,
  });

interface EventRow {
  id: string;
  title: string;
  episode_number: number | null;
  starts_on: string | null;
  classification: string;
}

const episodesOf = async (ctx: Ctx, workId: string) =>
  (
    await ctx.c.query<EventRow>(
      `select id, title, episode_number, starts_on::text, classification
       from public.events where work_id = $1 order by episode_number`,
      [workId],
    )
  ).rows;

const linksOf = async (ctx: Ctx, intakeId: string) =>
  (
    await ctx.c.query<{
      draft: { links: { to_type: string; to_id: string; role: string; origin: string }[] };
    }>("select draft from public.intake_items where id = $1", [intakeId])
  ).rows[0]!.draft.links.filter((l) => l.to_type === "event");

const postOf = async (ctx: Ctx, intakeId: string) =>
  (
    await ctx.c.query<{ draft: { post: Record<string, unknown> } }>(
      "select draft from public.intake_items where id = $1",
      [intakeId],
    )
  ).rows[0]!.draft.post;

describe("番組告知の回（決定記録 0090）", () => {
  it("レギュラーの作品の回が無ければ、作品名 #番号・配信日で作り、出演は付けずに紐付けの候補を足す", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const res = await create(ctx, "ep-370", "見本で会おう", "【26/7/6配信】#370");
      expect(res.status).toBe(201);
      const { id: intakeId } = (await res.json()) as { id: string };
      const [episode, ...rest] = await episodesOf(ctx, s.regular);
      expect(rest).toEqual([]);
      expect(episode).toMatchObject({
        title: "見本で会おう #370",
        episode_number: 370,
        starts_on: "2026-07-06",
        classification: "public",
      });
      const participants = await ctx.c.query(
        "select 1 from public.event_participants where event_id = $1",
        [episode!.id],
      );
      expect(participants.rows).toEqual([]);
      expect(await linksOf(ctx, intakeId)).toEqual([
        expect.objectContaining({ to_id: episode!.id, role: "about", origin: "rule" }),
      ]);
      // 投稿の日付は配信日（承認の画面で入れなくてよい）
      expect(await postOf(ctx, intakeId)).toEqual(
        expect.objectContaining({ published_date: "2026-07-06", published_date_precision: "day" }),
      );
      // 「まだまだ」の側の作品には作らない
      expect(await episodesOf(ctx, s.more)).toEqual([]);
    }));

  it("同じ番号の回があれば紐付けるだけで、日付が空なら埋める", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const existing = await id(
        ctx,
        `insert into public.events (kind, title, work_id, episode_number, classification)
         values ('episode', '既にある回', $1, 391, 'public') returning id`,
        [s.more],
      );
      const res = await create(ctx, "ep-391", "もっと!見本で会おう", "【26/11/30配信】#391");
      const { id: intakeId } = (await res.json()) as { id: string };
      expect(await episodesOf(ctx, s.more)).toEqual([
        expect.objectContaining({ id: existing, title: "既にある回", starts_on: "2026-11-30" }),
      ]);
      expect((await linksOf(ctx, intakeId)).map((l) => l.to_id)).toEqual([existing]);
    }));

  it("レギュラーでない作品の回は作らない。作品が決まらなければ何もしない", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const guest = await create(ctx, "ep-g1", "見本の歌番組", "【26/7/6配信】#12");
      const { id: guestId } = (await guest.json()) as { id: string };
      expect(await episodesOf(ctx, s.guest)).toEqual([]);
      expect(await linksOf(ctx, guestId)).toEqual([]);
      const unknown = await create(ctx, "ep-u1", "見本配信", "【26/7/6配信】#1");
      expect(unknown.status).toBe(201);
      const { id: unknownId } = (await unknown.json()) as { id: string };
      expect(await linksOf(ctx, unknownId)).toEqual([]);
      // 作品が決まらなくても、投稿の日付は配信日にする
      expect((await postOf(ctx, unknownId))["published_date"]).toBe("2026-07-06");
      expect(await episodesOf(ctx, s.regular)).toEqual([]);
    }));

  it("回の規則の印が無い下書き（ほかの入口）には何もしない", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const res = await create(ctx, "ep-370", "見本で会おう", "【26/7/6配信】#370", false);
      expect(res.status).toBe(201);
      const { id: intakeId } = (await res.json()) as { id: string };
      expect(await episodesOf(ctx, s.regular)).toEqual([]);
      expect(await linksOf(ctx, intakeId)).toEqual([]);
      expect(await postOf(ctx, intakeId)).not.toHaveProperty("published_date");
    }));

  it("本編の動画（episode_role: part_of）は、同じ回に part_of で紐付ける（決定記録 0091）", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      const notice = await create(ctx, "ep-370", "見本で会おう", "【26/7/6配信】#370");
      const main = await create(
        ctx,
        "ep-370-video",
        "見本で会おう",
        "【26/7/6配信】#370 特集",
        true,
        {
          archive_kind: "本編",
          episode_role: "part_of",
        },
      );
      const [episode, ...rest] = await episodesOf(ctx, s.regular);
      expect(rest).toEqual([]);
      const { id: noticeId } = (await notice.json()) as { id: string };
      const { id: mainId } = (await main.json()) as { id: string };
      expect(await linksOf(ctx, noticeId)).toEqual([
        expect.objectContaining({ to_id: episode!.id, role: "about" }),
      ]);
      expect(await linksOf(ctx, mainId)).toEqual([
        expect.objectContaining({ to_id: episode!.id, role: "part_of" }),
      ]);
    }));

  it("出どころが配信サービスでも、回の題名に作品名があればその作品の回にする", () =>
    withApi(async (ctx) => {
      const s = await setup(ctx);
      await create(ctx, "ep-371", "見本配信", "もっと！見本で会おう #371");
      expect(await episodesOf(ctx, s.more)).toEqual([
        expect.objectContaining({ episode_number: 371, starts_on: null }),
      ]);
      expect(await episodesOf(ctx, s.regular)).toEqual([]);
    }));
});
