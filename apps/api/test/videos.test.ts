// 動画の出番と切り抜き（設計書 決定記録 0096・0097）。人物・動画は架空のもの（中身の SHA-256 だけを使う）
import { seed } from "@aletheia/db/testing/fixtures";
import { insert } from "@aletheia/db/testing/sql";
import { describe, expect, it } from "vitest";
import { type Ctx, discordUser, tokenFor, withApi } from "./helpers.ts";
import { overlapShare } from "../src/videos.ts";

const LONG = "a".repeat(64);
const SHORT = "b".repeat(64);
const OTHER = "c".repeat(64);
const MINUTE = 60_000;

type Seed = Awaited<ReturnType<typeof seed>>;

async function videoAsset(
  ctx: Ctx,
  d: Seed,
  sha: string,
  position: number,
  duration: number | null = null,
): Promise<string> {
  return insert(ctx.c, "public.assets", {
    post_id: d.freePost.post,
    position: 200 + position,
    media_type: "video",
    title: `架空の動画 ${position}`,
    sha256: sha,
    duration_ms: duration,
    classification: "private",
    created_at: `2026-12-${10 + position}T00:00:00+09:00`,
  });
}

const PIXEL = Buffer.from("架空の画像").toString("base64");

function scan(sha: string, over: Record<string, unknown> = {}) {
  return {
    state: "done",
    sha256: sha,
    algorithm: "scenes-v2",
    model: "test:model@r1",
    duration_ms: 20 * MINUTE,
    width: 1920,
    height: 1080,
    elapsed_ms: 1234,
    people: [
      { label: "試験花子", presence_ms: 90_000 },
      { label: "卒業 架空", presence_ms: 5_000 },
    ],
    scenes: [
      { start_ms: 0, end_ms: 60_000, people: [] },
      { start_ms: 60_000, end_ms: 100_000, people: [[0, 0.62]] },
      { start_ms: 100_000, end_ms: 20 * MINUTE, people: [[1, 0.41]] },
    ],
    chapters: [{ start_ms: 0, end_ms: 20 * MINUTE }],
    appearances: [appearance(60_000, 100_000), appearance(300_000, 360_000)],
    sheets: [
      {
        columns: 10,
        count: 3,
        tile_width: 160,
        tile_height: 90,
        content_type: "image/jpeg",
        image: PIXEL,
      },
    ],
    ...over,
  };
}

function appearance(start_ms: number, end_ms: number) {
  return {
    label: "試験花子",
    start_ms,
    end_ms,
    presence_ms: end_ms - start_ms,
    score: 0.62,
    closeup: true,
    key_ms: start_ms + 1000,
    key_box: [0.1, 0.1, 0.4, 0.6],
  };
}

async function json<T>(res: Response, status = 200): Promise<T> {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as T;
}

interface List {
  counts: Record<"todo" | "finished" | "excluded" | "waiting" | "clips", number>;
  items: { sha256: string; excluded_by: string | null; pending: number; clips: number }[];
}
interface Detail {
  view: string;
  title: string;
  scenes: unknown[];
  sheets: { count: number }[];
  people: { label: string; entity_id: string | null }[];
  appearances_list: { id: string; start_ms: number; end_ms: number; state: string }[];
  clips_list: { id: string; appearance_id: string | null; start_ms: number; memo: string | null }[];
  next_todo: string | null;
}

const list = async (ctx: Ctx, view: string) =>
  json<List>(await ctx.call("GET", `/videos?view=${view}`));
const detail = async (ctx: Ctx, sha: string) =>
  json<Detail>(await ctx.call("GET", `/videos/${sha}`));
const decide = (ctx: Ctx, sha: string, body: unknown) =>
  ctx.call("POST", `/videos/${sha}/decide`, body);

describe("動画の出番と切り抜き", () => {
  it("調べる前は調べ待ち、書き込むと「これから」に出て、場面・出番・画像を読める", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await videoAsset(ctx, d, LONG, 1);
      expect((await list(ctx, "waiting")).items.map((v) => v.sha256)).toEqual([LONG]);

      const written = await json(await ctx.call("POST", "/video-scans", scan(LONG)));
      expect(written).toEqual({
        ok: true,
        appearances: 2,
        already_decided: 0,
        unknown_labels: ["卒業 架空"],
      });
      const todo = await list(ctx, "todo");
      expect(todo.counts).toEqual({ todo: 1, finished: 0, excluded: 0, waiting: 0, clips: 0 });
      expect(todo.items[0]).toMatchObject({ sha256: LONG, pending: 2, duration_ms: 1_200_000 });
      // メニューの件数にも出る
      const counts = await json<{ videos: number }>(await ctx.call("GET", "/intake/counts"));
      expect(counts.videos).toBe(1);
      const dashboard = await json<{ tasks: { open_videos: number } }>(
        await ctx.call("GET", "/dashboard"),
      );
      expect(dashboard.tasks.open_videos).toBe(1);

      const v = await detail(ctx, LONG);
      expect(v.title).toBe("架空の動画 1");
      expect(v.scenes[1]).toEqual({ start_ms: 60_000, end_ms: 100_000, people: [[0, 0.62]] });
      expect(v.people.map((p) => p.entity_id)).toEqual([d.person, null]);
      expect(v.appearances_list.map((a) => a.start_ms)).toEqual([60_000, 300_000]);
      const sheet = await ctx.call("GET", `/videos/${LONG}/sheets/0`);
      expect(sheet.headers.get("content-type")).toBe("image/jpeg");
      expect(Buffer.from(await sheet.arrayBuffer()).toString()).toBe("架空の画像");
      expect((await ctx.call("GET", `/videos/${LONG}/sheets/1`)).status).toBe(404);
    });
  });

  it("短い動画は規則で対象外になり、人が候補に戻せる。長い動画も人が対象外にできる", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await videoAsset(ctx, d, LONG, 1);
      await videoAsset(ctx, d, SHORT, 2);
      await ctx.call("POST", "/video-scans", scan(LONG));
      await ctx.call(
        "POST",
        "/video-scans",
        scan(SHORT, { duration_ms: 179_999, appearances: [appearance(0, 5000)] }),
      );
      const excluded = await list(ctx, "excluded");
      expect(excluded.items).toMatchObject([{ sha256: SHORT, excluded_by: "rule" }]);

      const userId = await discordUser(ctx.c, "11111111-0000-4000-8000-000000000001", "worker");
      const worker = await tokenFor(userId);
      await json(
        await ctx.call("POST", "/videos/review", { sha256s: [SHORT], decision: "needed" }, worker),
      );
      expect((await list(ctx, "todo")).items.map((v) => v.sha256)).toEqual([SHORT, LONG]);

      // まとめて対象外にする。残した切り抜き・調べた結果は消えない
      await json(await decide(ctx, LONG, { action: "keep", start_ms: 0, end_ms: 9000 }));
      const both = { sha256s: [SHORT, LONG], decision: "not_needed" };
      expect(await json(await ctx.call("POST", "/videos/review", both, worker))).toEqual({
        ok: true,
        updated: 2,
      });
      const after = await list(ctx, "excluded");
      expect(after.counts).toMatchObject({ todo: 0, excluded: 2, clips: 1 });
      expect(after.items.map((v) => v.excluded_by)).toEqual(["human", "human"]);
      expect((await detail(ctx, LONG)).clips_list).toHaveLength(1);
      await json(await ctx.call("POST", "/videos/review", { sha256s: [LONG], decision: "needed" }));
      expect((await detail(ctx, LONG)).view).toBe("todo");
      const none = { sha256s: [OTHER], decision: "needed" };
      expect((await ctx.call("POST", "/videos/review", none)).status).toBe(404);
    });
  });

  it("調べる前に対象外にした動画は、ワーカーに「調べなくてよい」と伝える", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await videoAsset(ctx, d, LONG, 1);
      await videoAsset(ctx, d, SHORT, 2);
      await ctx.call("POST", "/video-scans", scan(LONG));
      const body = { sha256s: [LONG, SHORT], decision: "not_needed" };
      await ctx.call("POST", "/videos/review", body);
      expect(await json(await ctx.call("GET", "/video-scans"))).toEqual({
        items: [{ sha256: LONG, algorithm: "scenes-v2", state: "done" }],
        skip: [SHORT],
      });
    });
  });

  it("残す・見送る・本人ではないを決めると済みになり、取り消すと切り抜きも消えて戻る", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await videoAsset(ctx, d, LONG, 1);
      await videoAsset(ctx, d, OTHER, 2);
      await ctx.call("POST", "/video-scans", scan(LONG));
      await ctx.call("POST", "/video-scans", scan(OTHER));
      const [first, second] = (await detail(ctx, LONG)).appearances_list;

      // 1 つの出番から 2 本残す
      const keep = { action: "keep", appearance_id: first!.id };
      await json(
        await decide(ctx, LONG, { ...keep, start_ms: 60_000, end_ms: 70_000, more: true }),
      );
      expect((await detail(ctx, LONG)).appearances_list[0]!.state).toBe("pending");
      await json(
        await decide(ctx, LONG, { ...keep, start_ms: 80_000, end_ms: 95_000, memo: " 自己紹介 " }),
      );
      expect(
        (await decide(ctx, LONG, { action: "dismiss", appearance_id: first!.id })).status,
      ).toBe(409);
      await json(await decide(ctx, LONG, { action: "reject", appearance_id: second!.id }));

      const done = await detail(ctx, LONG);
      expect(done.view).toBe("finished");
      expect(done.next_todo).toBe(OTHER);
      expect(done.appearances_list.map((a) => a.state)).toEqual(["kept", "rejected"]);
      expect(done.clips_list.map((k) => k.memo)).toEqual([null, "自己紹介"]);

      const clips = await json<{
        total: number;
        items: { start_ms: number; tile: { sheet: number; index: number } }[];
      }>(await ctx.call("GET", "/video-clips"));
      expect(clips.total).toBe(2);
      expect(clips.items[0]).toMatchObject({ tile: { sheet: 0, index: 1, columns: 10 } });

      await json(await ctx.call("POST", `/video-appearances/${first!.id}/undo`));
      const undone = await detail(ctx, LONG);
      expect(undone.view).toBe("todo");
      expect(undone.clips_list).toEqual([]);
      expect((await ctx.call("POST", `/video-appearances/${first!.id}/undo`)).status).toBe(404);
    });
  });

  it("出番から途中まで残して残りを見送ると「残した」になり、切り抜きを消すと決め直せる", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await videoAsset(ctx, d, LONG, 1);
      await ctx.call("POST", "/video-scans", scan(LONG));
      const [first] = (await detail(ctx, LONG)).appearances_list;
      const { clip_id } = await json<{ clip_id: string }>(
        await decide(ctx, LONG, {
          action: "keep",
          appearance_id: first!.id,
          start_ms: 60_000,
          end_ms: 70_000,
          more: true,
        }),
      );
      const reject = { action: "reject", appearance_id: first!.id };
      expect((await decide(ctx, LONG, reject)).status).toBe(409);
      await json(await decide(ctx, LONG, { action: "dismiss", appearance_id: first!.id }));
      expect((await detail(ctx, LONG)).appearances_list[0]!.state).toBe("kept");

      const edited = { start_ms: 61_000, end_ms: 69_000, memo: "あいさつ" };
      await json(await ctx.call("POST", `/video-clips/${clip_id}`, edited));
      expect((await detail(ctx, LONG)).clips_list[0]).toMatchObject(edited);
      await json(await ctx.call("POST", `/video-clips/${clip_id}/remove`));
      expect((await detail(ctx, LONG)).appearances_list[0]!.state).toBe("pending");
    });
  });

  it("調べ直しても、決めた出番と切り抜きは変えず、重なる出番は書かない。前の画像は片付ける", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await videoAsset(ctx, d, LONG, 1);
      await ctx.call("POST", "/video-scans", scan(LONG));
      const [first] = (await detail(ctx, LONG)).appearances_list;
      await json(
        await decide(ctx, LONG, {
          action: "keep",
          appearance_id: first!.id,
          start_ms: 62_000,
          end_ms: 90_000,
        }),
      );
      const again = scan(LONG, {
        appearances: [
          appearance(58_000, 102_000),
          appearance(200_000, 230_000),
          appearance(305_000, 350_000),
        ],
      });
      expect(await json(await ctx.call("POST", "/video-scans", again))).toMatchObject({
        appearances: 2,
        already_decided: 1,
      });
      const v = await detail(ctx, LONG);
      expect(v.appearances_list.map((a) => [a.start_ms, a.state])).toEqual([
        [60_000, "kept"],
        [200_000, "pending"],
        [305_000, "pending"],
      ]);
      expect(v.clips_list).toHaveLength(1);
      const paths = [...ctx.files.files.values()].map((f) => f.path);
      expect(paths.filter((p) => p.startsWith("_thumbnails/scenes/"))).toHaveLength(1);

      // 読めなかったと言われても、前の結果は残す
      const failed = { state: "failed", sha256: LONG, algorithm: "scenes-v3", error: "壊れている" };
      await json(await ctx.call("POST", "/video-scans", failed));
      expect((await detail(ctx, LONG)).view).toBe("todo");
    });
  });

  it("読めなかった動画は調べ待ちに理由つきで出し、出番の無い長い動画は自分で選んで残すと済みになる", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await videoAsset(ctx, d, LONG, 1);
      const failed = { state: "failed", sha256: LONG, algorithm: "scenes-v2", error: "映像がない" };
      await json(await ctx.call("POST", "/video-scans", failed));
      expect((await list(ctx, "waiting")).items[0]).toMatchObject({
        scan: { state: "failed", error: "映像がない" },
      });
      await json(await ctx.call("POST", "/video-scans", scan(LONG, { appearances: [] })));
      expect((await detail(ctx, LONG)).view).toBe("todo");
      await json(await decide(ctx, LONG, { action: "keep", start_ms: 1000, end_ms: 9000 }));
      expect((await detail(ctx, LONG)).view).toBe("finished");
    });
  });

  it("範囲の誤り・知らない動画・権限の無い人を断る", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await videoAsset(ctx, d, LONG, 1);
      await ctx.call("POST", "/video-scans", scan(LONG));
      const keep = (start_ms: number, end_ms: number) =>
        decide(ctx, LONG, { action: "keep", start_ms, end_ms });
      expect((await keep(5000, 5100)).status).toBe(400);
      expect((await keep(9000, 5000)).status).toBe(400);
      expect((await keep(0, 21 * MINUTE)).status).toBe(400);
      expect((await ctx.call("POST", "/video-scans", scan(OTHER))).status).toBe(404);
      const wrongTiles = scan(LONG, { scenes: [{ start_ms: 0, end_ms: 9, people: [] }] });
      expect((await ctx.call("POST", "/video-scans", wrongTiles)).status).toBe(400);

      const viewer = await tokenFor(
        await discordUser(ctx.c, "22222222-0000-4000-8000-000000000001", "viewer"),
      );
      const worker = await tokenFor(
        await discordUser(ctx.c, "33333333-0000-4000-8000-000000000001", "worker"),
      );
      for (const path of ["/videos", `/videos/${LONG}`, "/video-clips"]) {
        expect((await ctx.call("GET", path, undefined, viewer)).status, path).toBe(403);
        expect((await ctx.call("GET", path, undefined, worker)).status, path).toBe(200);
      }
      expect((await ctx.call("GET", "/video-scans", undefined, worker)).status).toBe(403);
      expect((await ctx.call("POST", "/video-scans", scan(LONG), worker)).status).toBe(403);
    });
  });
});

describe("overlapShare", () => {
  it("新しい出番のうち、決めた出番に覆われた割合", () => {
    const a = { start_ms: 0, end_ms: 100 };
    expect(overlapShare(a, [{ start_ms: 50, end_ms: 300 }])).toBe(0.5);
    expect(overlapShare(a, [])).toBe(0);
  });
});
