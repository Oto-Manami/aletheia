// 顔認識の候補（設計書 決定記録 0085・0087）。人物・画像は架空のもの（中身の SHA-256 だけを使う）
import { seed } from "@aletheia/db/testing/fixtures";
import { insert } from "@aletheia/db/testing/sql";
import { describe, expect, it } from "vitest";
import { type Ctx, discordUser, tokenFor, withApi } from "./helpers.ts";

const MODEL = "test:model";
const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

type Seed = Awaited<ReturnType<typeof seed>>;

/** 架空の画像の素材（中身の SHA-256 だけを持つ）を、無料の投稿に 1 つ足す */
async function imageAsset(ctx: Ctx, d: Seed, sha: string, position: number): Promise<string> {
  return insert(ctx.c, "public.assets", {
    post_id: d.freePost.post,
    position: 100 + position,
    media_type: "image",
    sha256: sha,
    width: 800,
    height: 600,
    classification: "public",
  });
}

function face(
  labels: [string, number][],
  bbox: [number, number, number, number] = [10, 20, 110, 140],
) {
  return {
    bbox,
    det_score: 0.9,
    candidates: labels.map(([label, score]) => ({ label, score })),
  };
}

async function json<T>(res: Response, status = 200): Promise<T> {
  expect(res.status, await res.clone().text()).toBe(status);
  return (await res.json()) as T;
}

interface ReviewItem {
  id: string;
  sha256: string;
  candidates: { entity_id: string | null; label: string; score: number }[];
  assets: { id: string }[];
  tagged: string[];
}

async function appearsLinks(ctx: Ctx, assetId: string) {
  const { rows } = await ctx.c.query<{
    to_id: string;
    origin: string;
    confidence: string;
    review_state: string;
  }>(
    `select to_id, origin, confidence::text, review_state from public.links
     where from_type = 'asset' and from_id = $1 and role = 'appears' order by to_id`,
    [assetId],
  );
  return rows;
}

describe("顔認識の候補", () => {
  it("調べていない画像を返し、書き込むと名前を人物に引き当て、調べた画像は返さない", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await imageAsset(ctx, d, SHA_A, 1);
      await imageAsset(ctx, d, SHA_B, 2);

      const queue = await json<{ items: { sha256: string }[] }>(
        await ctx.call("GET", `/faces/queue?model=${MODEL}`),
      );
      expect(queue.items.map((i) => i.sha256).sort()).toEqual([SHA_A, SHA_B]);

      const written = await json<{ faces: number; unknown_labels: string[] }>(
        await ctx.call("POST", "/faces/detections", {
          model: MODEL,
          images: [
            {
              sha256: SHA_A,
              width: 800,
              height: 600,
              // 空白の有無は問わない。参照にだけいる人（人物の無い名前）は知らせる
              faces: [
                face([
                  ["試験花子", 0.61],
                  ["卒業 架空", 0.3],
                ]),
              ],
            },
            { sha256: SHA_B, faces: [] },
          ],
        }),
      );
      expect(written).toEqual({
        ok: true,
        faces: 1,
        already_decided: 0,
        unknown_labels: ["卒業 架空"],
      });

      const after = await json<{ items: unknown[] }>(
        await ctx.call("GET", `/faces/queue?model=${MODEL}`),
      );
      expect(after.items).toEqual([]);
      // 別のモデルなら、また調べる
      const other = await json<{ items: unknown[] }>(
        await ctx.call("GET", "/faces/queue?model=other"),
      );
      expect(other.items).toHaveLength(2);

      const review = await json<{ total_pending: number; items: ReviewItem[] }>(
        await ctx.call("GET", "/faces/review"),
      );
      expect(review.total_pending).toBe(1);
      // メニューの件数とダッシュボードの「やること」にも、確かめていない顔の数が出る（#222）
      const counts = await json<{ faces: number }>(await ctx.call("GET", "/intake/counts"));
      expect(counts.faces).toBe(1);
      const dashboard = await json<{ tasks: { pending_faces: number } }>(
        await ctx.call("GET", "/dashboard"),
      );
      expect(dashboard.tasks.pending_faces).toBe(1);
      expect(review.items[0]!.candidates[0]).toEqual({
        entity_id: d.person,
        label: "試験花子",
        score: 0.61,
      });
      expect(review.items[0]!.candidates[1]!.entity_id).toBeNull();
    });
  });

  it("untagged=1 なら、写っている人が付いた画像を返さない", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const tagged = await imageAsset(ctx, d, SHA_A, 1);
      await imageAsset(ctx, d, SHA_B, 2);
      await insert(ctx.c, "public.links", {
        from_type: "asset",
        from_id: tagged,
        to_type: "entity",
        to_id: d.person,
        role: "appears",
        classification: "public",
      });
      const queue = await json<{ items: { sha256: string }[] }>(
        await ctx.call("GET", `/faces/queue?model=${MODEL}&untagged=1`),
      );
      expect(queue.items.map((i) => i.sha256)).toEqual([SHA_B]);
    });
  });

  it("採用は AI の提案として、候補にいない人を選べば人が付けたものとして、却下は却下した提案として残る", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const asset = await imageAsset(ctx, d, SHA_A, 1);
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_A,
            faces: [
              face([
                ["試験 花子", 0.62],
                ["試験 次郎", 0.41],
              ]),
              face([["試験 次郎", 0.55]], [200, 20, 300, 140]),
              face([["試験 花子", 0.33]], [400, 20, 500, 140]),
            ],
          },
        ],
      });
      const { items } = await json<{ items: ReviewItem[] }>(await ctx.call("GET", "/faces/review"));
      const byTop = (label: string, score: number) =>
        items.find((i) => i.candidates[0]!.label === label && i.candidates[0]!.score === score)!;

      const worker = await discordUser(ctx.c, "11111111-1111-4111-8111-111111111111", "worker");
      const token = await tokenFor(worker);
      const decided = await json<{ decided: number; skipped: string[] }>(
        await ctx.call(
          "POST",
          "/faces/decide",
          {
            items: [
              { id: byTop("試験 花子", 0.62).id, decision: "accept" },
              // 候補（試験 次郎）ではなく、候補にいない人を選ぶ
              { id: byTop("試験 次郎", 0.55).id, decision: "accept", entity_id: d.unclassified },
              { id: byTop("試験 花子", 0.33).id, decision: "reject" },
            ],
          },
          token,
        ),
      );
      expect(decided).toEqual({ ok: true, decided: 3, skipped: [] });

      const links = await appearsLinks(ctx, asset);
      expect(links).toEqual(
        expect.arrayContaining([
          // 1 つ目の顔で採用した（後から 3 つ目の顔で却下しても、採用は残る）
          { to_id: d.person, origin: "ai", confidence: "0.620", review_state: "accepted" },
          { to_id: d.unclassified, origin: "human", confidence: "1.000", review_state: "accepted" },
        ]),
      );
      expect(links).toHaveLength(2);

      // 決めた顔は、もう一度決められず、書き込み直しても変わらない
      const again = await json<{ decided: number; skipped: string[] }>(
        await ctx.call(
          "POST",
          "/faces/decide",
          { items: [{ id: byTop("試験 花子", 0.62).id, decision: "reject" }] },
          token,
        ),
      );
      expect(again.decided).toBe(0);
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [{ sha256: SHA_A, faces: [face([["試験 次郎", 0.9]])] }],
      });
      const { rows } = await ctx.c.query<{ state: string; top: string }>(
        `select state, candidates -> 0 ->> 'label' as top from public.face_detections
         where image_sha256 = $1 and face_index = 0`,
        [SHA_A],
      );
      expect(rows[0]).toEqual({ state: "accepted", top: "試験 花子" });

      const stats = await json<{
        people: { name: string; accepted: number; rejected: number; replaced: number }[];
        confusions: { top: { name: string }; chosen: { name: string }; count: number }[];
      }>(await ctx.call("GET", "/faces/stats", undefined, token));
      expect(stats.people).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "試験 花子", accepted: 1, rejected: 1, replaced: 0 }),
          expect.objectContaining({ name: "試験 次郎", accepted: 0, rejected: 0, replaced: 1 }),
        ]),
      );
      expect(stats.confusions.map((x) => [x.top.name, x.chosen.name, x.count])).toEqual([
        ["試験 次郎", "未設定 四郎", 1],
      ]);
    });
  });

  it("却下した提案は、別の顔で採用すれば採用に直る", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const asset = await imageAsset(ctx, d, SHA_A, 1);
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_A,
            faces: [face([["試験 次郎", 0.4]]), face([["試験 次郎", 0.7]], [200, 20, 300, 140])],
          },
        ],
      });
      const { items } = await json<{ items: ReviewItem[] }>(await ctx.call("GET", "/faces/review"));
      const low = items.find((i) => i.candidates[0]!.score === 0.4)!;
      const high = items.find((i) => i.candidates[0]!.score === 0.7)!;
      await json(
        await ctx.call("POST", "/faces/decide", { items: [{ id: low.id, decision: "reject" }] }),
      );
      expect(await appearsLinks(ctx, asset)).toEqual([
        { to_id: d.otherMember, origin: "ai", confidence: "0.400", review_state: "rejected" },
      ]);
      await json(
        await ctx.call("POST", "/faces/decide", { items: [{ id: high.id, decision: "accept" }] }),
      );
      expect((await appearsLinks(ctx, asset))[0]!.review_state).toBe("accepted");
    });
  });

  it("人ごとに絞り込める", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await imageAsset(ctx, d, SHA_A, 1);
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_A,
            faces: [face([["試験 花子", 0.6]]), face([["試験 次郎", 0.6]], [200, 20, 300, 140])],
          },
        ],
      });
      const only = await json<{ items: ReviewItem[] }>(
        await ctx.call("GET", `/faces/review?entity_id=${d.otherMember}`),
      );
      expect(only.items.map((i) => i.candidates[0]!.label)).toEqual(["試験 次郎"]);
    });
  });

  it("判定済みの顔を、誰がいつ決めたかと一緒に見られ、取り消すと紐付けも消える", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const asset = await imageAsset(ctx, d, SHA_A, 1);
      // 人が前から付けていた紐付けは、取り消しても消えない
      await insert(ctx.c, "public.links", {
        from_type: "asset",
        from_id: asset,
        to_type: "entity",
        to_id: d.unclassified,
        role: "appears",
        classification: "public",
      });
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_A,
            faces: [
              face([["試験 花子", 0.62]]),
              face([["試験 次郎", 0.5]], [200, 20, 300, 140]),
              face([["未設定 四郎", 0.45]], [400, 20, 500, 140]),
            ],
          },
        ],
      });
      const { items } = await json<{ items: ReviewItem[] }>(await ctx.call("GET", "/faces/review"));
      const byTop = (label: string) => items.find((i) => i.candidates[0]!.label === label)!;
      const worker = await tokenFor(
        await discordUser(ctx.c, "44444444-4444-4444-8444-444444444444", "worker"),
      );
      await json(
        await ctx.call(
          "POST",
          "/faces/decide",
          {
            items: [
              { id: byTop("試験 花子").id, decision: "accept" },
              { id: byTop("試験 次郎").id, decision: "reject" },
              { id: byTop("未設定 四郎").id, decision: "accept" },
            ],
          },
          worker,
        ),
      );

      interface Decided {
        id: string;
        state: string;
        chosen: { entity_id: string; name: string } | null;
        reviewed_at: string;
        candidates: { label: string }[];
      }
      const all = await json<{ items: Decided[] }>(
        await ctx.call("GET", "/faces/decided", undefined, worker),
      );
      expect(all.items).toHaveLength(3);
      const hanako = all.items.find((i) => i.candidates[0]!.label === "試験 花子")!;
      expect(hanako.state).toBe("accepted");
      expect(hanako.chosen).toEqual({ entity_id: d.person, name: "試験 花子" });
      expect(typeof hanako.reviewed_at).toBe("string");

      const rejected = await json<{ items: Decided[] }>(
        await ctx.call("GET", "/faces/decided?state=rejected", undefined, worker),
      );
      expect(rejected.items.map((i) => i.candidates[0]!.label)).toEqual(["試験 次郎"]);
      const onlyHanako = await json<{ items: Decided[] }>(
        await ctx.call("GET", `/faces/decided?entity_id=${d.person}`, undefined, worker),
      );
      expect(onlyHanako.items.map((i) => i.id)).toEqual([hanako.id]);

      // 採用・却下・人が前から付けていた人の採用を、それぞれ取り消す
      for (const label of ["試験 花子", "試験 次郎", "未設定 四郎"]) {
        await json(await ctx.call("POST", `/faces/${byTop(label).id}/undo`, undefined, worker));
      }
      expect(await appearsLinks(ctx, asset)).toEqual([
        expect.objectContaining({
          to_id: d.unclassified,
          origin: "human",
          review_state: "accepted",
        }),
      ]);
      const back = await json<{ total_pending: number }>(await ctx.call("GET", "/faces/review"));
      expect(back.total_pending).toBe(3);
      expect(
        (await ctx.call("POST", `/faces/${byTop("試験 花子").id}/undo`, undefined, worker)).status,
      ).toBe(400);
    });
  });

  it("却下した提案を別の顔で採用に直したときも、取り消せば消える", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const asset = await imageAsset(ctx, d, SHA_A, 1);
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_A,
            faces: [face([["試験 次郎", 0.4]]), face([["試験 次郎", 0.7]], [200, 20, 300, 140])],
          },
        ],
      });
      const { items } = await json<{ items: ReviewItem[] }>(await ctx.call("GET", "/faces/review"));
      const low = items.find((i) => i.candidates[0]!.score === 0.4)!;
      const high = items.find((i) => i.candidates[0]!.score === 0.7)!;
      await json(
        await ctx.call("POST", "/faces/decide", { items: [{ id: low.id, decision: "reject" }] }),
      );
      await json(
        await ctx.call("POST", "/faces/decide", { items: [{ id: high.id, decision: "accept" }] }),
      );
      expect(await appearsLinks(ctx, asset)).toEqual([
        { to_id: d.otherMember, origin: "ai", confidence: "0.700", review_state: "accepted" },
      ]);
      await json(await ctx.call("POST", `/faces/${high.id}/undo`));
      expect(await appearsLinks(ctx, asset)).toEqual([]);
    });
  });

  it("記録だけの素材（原本を持たない）は調べず、その画像にしか無い顔は確かめる一覧に出さない", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await imageAsset(ctx, d, SHA_A, 1);
      const recordOnly = await imageAsset(ctx, d, SHA_B, 2);
      await ctx.c.query("update public.assets set file_policy = 'reference_only' where id = $1", [
        recordOnly,
      ]);
      const queue = await json<{ items: { sha256: string }[] }>(
        await ctx.call("GET", `/faces/queue?model=${MODEL}`),
      );
      expect(queue.items.map((i) => i.sha256)).toEqual([SHA_A]);

      // 前に調べてしまっていた、記録だけの素材の画像の顔
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          { sha256: SHA_A, faces: [face([["試験 花子", 0.6]])] },
          { sha256: SHA_B, faces: [face([["試験 花子", 0.6]])] },
        ],
      });
      const review = await json<{ total_pending: number; items: ReviewItem[] }>(
        await ctx.call("GET", "/faces/review"),
      );
      expect(review.total_pending).toBe(1);
      expect(review.items.map((i) => i.sha256)).toEqual([SHA_A]);

      // 人ごとの残りの数も、その人の一覧に出る顔の数と同じ（出ない顔を数えない）
      const top = review.items[0]!.candidates[0]!.entity_id;
      const mine = await json<{ items: ReviewItem[] }>(
        await ctx.call("GET", `/faces/review?entity_id=${top}`),
      );
      const stats = await json<{ people: { entity_id: string; pending: number }[] }>(
        await ctx.call("GET", "/faces/stats"),
      );
      expect(mine.items).toHaveLength(1);
      expect(stats.people).toMatchObject([{ entity_id: top, pending: 1 }]);
    });
  });

  it("参照の版が変わって調べ直すと、確かめていない顔は置き換わり、確かめた顔は残って二度出ない", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await imageAsset(ctx, d, SHA_A, 1);
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_A,
            faces: [
              face([["試験 花子", 0.6]], [10, 20, 110, 140]),
              face([["試験 花子", 0.4]], [300, 20, 400, 140]),
            ],
          },
        ],
      });
      const first = await json<{ items: ReviewItem[] }>(await ctx.call("GET", "/faces/review"));
      const decidedFace = first.items.find((i) => i.candidates[0]!.score === 0.6)!;
      await json(
        await ctx.call("POST", "/faces/decide", {
          items: [{ id: decidedFace.id, decision: "accept" }],
        }),
      );

      // 新しい版では、まだ調べていない画像として返る
      const V2 = `${MODEL}@v2`;
      const queue = await json<{ items: { sha256: string }[] }>(
        await ctx.call("GET", `/faces/queue?model=${V2}`),
      );
      expect(queue.items.map((i) => i.sha256)).toEqual([SHA_A]);
      const written = await json<{ faces: number; already_decided: number }>(
        await ctx.call("POST", "/faces/detections", {
          model: V2,
          images: [
            {
              sha256: SHA_A,
              faces: [
                // 確かめた顔と同じ所（少しずれていても同じ顔）
                face([["試験 花子", 0.7]], [12, 22, 112, 142]),
                // 確かめていない顔は、新しい候補に置き換わる
                face([["試験 花子", 0.55]], [302, 20, 402, 140]),
              ],
            },
          ],
        }),
      );
      expect(written).toMatchObject({ faces: 1, already_decided: 1 });
      const review = await json<{ total_pending: number; items: ReviewItem[] }>(
        await ctx.call("GET", "/faces/review"),
      );
      expect(review.total_pending).toBe(1);
      expect(review.items[0]!.candidates[0]!.score).toBe(0.55);
      const { rows } = await ctx.c.query<{ model: string; state: string }>(
        "select model, state from public.face_detections order by model, state",
      );
      expect(rows).toEqual([
        { model: MODEL, state: "accepted" },
        { model: V2, state: "pending" },
      ]);

      // 確かめた顔しか無ければ、調べた印だけを残す（また調べない）
      await ctx.call("POST", "/faces/detections", {
        model: `${MODEL}@v3`,
        images: [{ sha256: SHA_A, faces: [face([["試験 花子", 0.7]], [10, 20, 110, 140])] }],
      });
      const states = await ctx.c.query<{ model: string; state: string }>(
        "select model, state from public.face_detections order by model, state",
      );
      expect(states.rows).toEqual([
        { model: MODEL, state: "accepted" },
        { model: `${MODEL}@v3`, state: "none" },
      ]);
      const v3 = await json<{ items: unknown[] }>(
        await ctx.call("GET", `/faces/queue?model=${MODEL}@v3`),
      );
      expect(v3.items).toEqual([]);
    });
  });

  it("確かめた顔の枠と決めた人を、頁に分けて返す", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await imageAsset(ctx, d, SHA_A, 1);
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_A,
            faces: [
              face([["試験 花子", 0.6]], [10, 20, 110, 140]),
              face([["試験 花子", 0.4]], [300, 20, 400, 140]),
              face([["試験 花子", 0.35]], [500, 20, 600, 140]),
            ],
          },
        ],
      });
      const review = await json<{ items: ReviewItem[] }>(await ctx.call("GET", "/faces/review"));
      const byScore = (s: number) => review.items.find((i) => i.candidates[0]!.score === s)!.id;
      await json(
        await ctx.call("POST", "/faces/decide", {
          items: [
            { id: byScore(0.6), decision: "accept" },
            { id: byScore(0.4), decision: "reject" },
          ],
        }),
      );
      type Labels = {
        items: {
          id: string;
          sha256: string;
          bbox: number[];
          state: string;
          chosen: string | null;
          top_label: string;
        }[];
        next: string | null;
      };
      const page1 = await json<Labels>(await ctx.call("GET", "/faces/labels?limit=1"));
      expect(page1.items).toHaveLength(1);
      expect(page1.next).toBe(page1.items[0]!.id);
      const page2 = await json<Labels>(
        await ctx.call("GET", `/faces/labels?limit=1&after=${page1.next}`),
      );
      const page3 = await json<Labels>(
        await ctx.call("GET", `/faces/labels?limit=1&after=${page2.next}`),
      );
      expect(page3).toEqual({ items: [], next: null });
      const all = [...page1.items, ...page2.items].sort((a, b) => a.state.localeCompare(b.state));
      expect(all).toEqual([
        {
          id: byScore(0.6),
          sha256: SHA_A,
          model: MODEL,
          bbox: [10, 20, 110, 140],
          state: "accepted",
          chosen: "試験 花子",
          top_label: "試験 花子",
        },
        {
          id: byScore(0.4),
          sha256: SHA_A,
          model: MODEL,
          bbox: [300, 20, 400, 140],
          state: "rejected",
          chosen: null,
          top_label: "試験 花子",
        },
      ]);
    });
  });

  it("確かめると精度に効く顔から先に出し、理由を添える（決定記録 0100）", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await insert(ctx.c, "public.entities", {
        type: "person",
        canonical_name: "架空 次郎",
        classification: "public",
      });
      await imageAsset(ctx, d, SHA_A, 1);
      await imageAsset(ctx, d, SHA_B, 2);
      const at = (n: number, size = 100): [number, number, number, number] => [
        n * 200,
        0,
        n * 200 + size,
        size,
      ];
      // 「試験 花子」は、採用した顔が 20 件ある（参照は足りている）
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_B,
            faces: Array.from({ length: 20 }, (_, n) => face([["試験 花子", 0.6]], at(n))),
          },
        ],
      });
      const known = await json<{ items: ReviewItem[] }>(await ctx.call("GET", "/faces/review"));
      await json(
        await ctx.call("POST", "/faces/decide", {
          items: known.items.map((i) => ({ id: i.id, decision: "accept" })),
        }),
      );
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [
          {
            sha256: SHA_A,
            faces: [
              // 1 位と 2 位が離れていて、参照も足りている
              face(
                [
                  ["試験 花子", 0.7],
                  ["架空 次郎", 0.2],
                ],
                at(0),
              ),
              // 取り違えやすい
              face(
                [
                  ["試験 花子", 0.5],
                  ["架空 次郎", 0.48],
                ],
                at(1),
              ),
              // 参照が少ない人
              face(
                [
                  ["架空 次郎", 0.6],
                  ["試験 花子", 0.3],
                ],
                at(2),
              ),
              // 参照が少なく、取り違えやすい
              face(
                [
                  ["架空 次郎", 0.45],
                  ["試験 花子", 0.44],
                ],
                at(3),
              ),
              // 小さくて参照に足せない
              face(
                [
                  ["架空 次郎", 0.45],
                  ["試験 花子", 0.44],
                ],
                at(4, 30),
              ),
              // 参照とほとんど同じ
              face(
                [
                  ["架空 次郎", 0.9],
                  ["試験 花子", 0.2],
                ],
                at(5),
              ),
              // どの人物でもない名前（参照を足しようがない）
              face(
                [
                  ["だれか", 0.6],
                  ["試験 花子", 0.2],
                ],
                at(6),
              ),
            ],
          },
        ],
      });
      type Item = ReviewItem & { bbox: number[]; reasons: string[] };
      const review = await json<{ items: Item[] }>(await ctx.call("GET", "/faces/review"));
      expect(review.items).toHaveLength(7);
      const nth = (i: Item) => i.bbox[0]! / 200;
      // 無作為に混ぜたものを除けば、効く順
      const chosen = review.items.filter((i) => !i.reasons.includes("random"));
      const order = [3, 2, 1, 4, 0, 5, 6].filter((n) => chosen.some((i) => nth(i) === n));
      const useful = chosen.filter((i) => i.reasons.length > 0);
      expect(useful.map(nth)).toEqual(order.filter((n) => [3, 2, 1].includes(n)));
      const expected: Record<number, string[]> = {
        3: ["close", "few"],
        2: ["few"],
        1: ["close"],
        0: [],
        4: [],
        5: [],
        6: [],
      };
      for (const i of chosen) expect(i.reasons, `${nth(i)} 番目の顔`).toEqual(expected[nth(i)]);

      // 人を絞ると、無作為のものは混ぜない
      const jiro = review.items.find((i) => nth(i) === 2)!.candidates[0]!.entity_id;
      const mine = await json<{ items: Item[] }>(
        await ctx.call("GET", `/faces/review?entity_id=${jiro}`),
      );
      expect(mine.items.map(nth)).toEqual([3, 2, 4, 5]);
    });
  });

  it("5 件に 1 件は、無作為に選んだ顔を混ぜる", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await imageAsset(ctx, d, SHA_A, 1);
      await imageAsset(ctx, d, SHA_B, 2);
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [SHA_A, SHA_B].map((sha, k) => ({
          sha256: sha,
          faces: Array.from({ length: 50 }, (_, n) =>
            face([["試験 花子", 0.3 + (k * 50 + n) / 1000]], [n * 200, 0, n * 200 + 100, 100]),
          ),
        })),
      });
      const review = await json<{ items: { id: string; reasons: string[] }[] }>(
        await ctx.call("GET", "/faces/review?limit=200"),
      );
      expect(new Set(review.items.map((i) => i.id)).size).toBe(100);
      const random = review.items.flatMap((i, n) => (i.reasons.includes("random") ? [n + 1] : []));
      // どちらの顔も残っている間は、ちょうど 5 件ごと
      expect(random.length).toBeGreaterThan(0);
      const both = Math.min(random.length * 5, Math.floor((100 - random.length) / 4) * 5);
      expect(random.filter((n) => n <= both)).toEqual(
        Array.from({ length: both / 5 }, (_, n) => (n + 1) * 5),
      );
    });
  });

  it("参照を育てるのを試した結果を残し、確かめた顔の今の数と一緒に新しい順に返す（決定記録 0100）", async () => {
    await withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await imageAsset(ctx, d, SHA_A, 1);
      const run = {
        tried_at: "2026-10-12T05:41:00+09:00",
        model: MODEL,
        threshold: 0.3,
        version_before: null,
        version_after: "r1a2b3c4",
        adopted: true,
        method: "both",
        judged: 120,
        next_after: 30,
        holdout_faces: 25,
        tagged_people: 60,
        results: {
          official: { hits: 15, wrong: 6, missed: 1, found: 48 },
          current: { hits: 15, wrong: 6, missed: 1, found: 48 },
          candidate: { hits: 18, wrong: 2, missed: 0, found: 55 },
        },
        people: [
          {
            label: "試験花子", // 名前の空白は問わない
            references: 8,
            negatives: 3,
            faces: 12,
            hits: { official: 9, current: 9, candidate: 11 },
            wrong: { official: 4, current: 4, candidate: 1 },
            tagged: 40,
            found: { official: 33, current: 33, candidate: 37 },
          },
          {
            label: "だれか",
            references: 0,
            negatives: 0,
            faces: 1,
            hits: { official: 0, current: 0, candidate: 0 },
            wrong: { official: 1, current: 1, candidate: 1 },
            tagged: 0,
            found: { official: 0, current: 0, candidate: 0 },
          },
        ],
      };
      const empty = await json(await ctx.call("GET", "/faces/learning-runs"));
      expect(empty).toEqual({ judged: 0, items: [] });
      expect(await json(await ctx.call("POST", "/faces/learning-runs", run), 201)).toEqual({
        created: true,
      });
      // 送り直しても増えない
      expect(await json(await ctx.call("POST", "/faces/learning-runs", run))).toEqual({
        created: false,
      });
      await json(
        await ctx.call("POST", "/faces/learning-runs", {
          ...run,
          tried_at: "2026-10-20T05:41:00+09:00",
          adopted: false,
          version_before: "r1a2b3c4",
        }),
        201,
      );
      await ctx.call("POST", "/faces/detections", {
        model: MODEL,
        images: [{ sha256: SHA_A, faces: [face([["試験 花子", 0.6]])] }],
      });
      const review = await json<{ items: ReviewItem[] }>(await ctx.call("GET", "/faces/review"));
      await ctx.call("POST", "/faces/decide", {
        items: [{ id: review.items[0]!.id, decision: "reject" }],
      });

      const got = await json<{
        judged: number;
        items: {
          adopted: boolean;
          version_before: string | null;
          results: unknown;
          people: { label: string; entity_id: string | null }[];
        }[];
      }>(await ctx.call("GET", "/faces/learning-runs"));
      expect(got.judged).toBe(1);
      expect(got.items.map((i) => i.adopted)).toEqual([false, true]);
      expect(got.items[1]).toMatchObject({
        version_before: null,
        tagged_people: 60,
        results: run.results,
      });
      expect(got.items[1]!.people.map((p) => p.entity_id !== null)).toEqual([true, false]);

      expect((await ctx.call("POST", "/faces/learning-runs", { ...run, judged: -1 })).status).toBe(
        400,
      );
    });
  });

  it("閲覧者は見られず、作業者はワーカーの書き込みができない", async () => {
    await withApi(async (ctx) => {
      await seed(ctx.c);
      const viewer = await tokenFor(
        await discordUser(ctx.c, "22222222-2222-4222-8222-222222222222", "viewer"),
      );
      const worker = await tokenFor(
        await discordUser(ctx.c, "33333333-3333-4333-8333-333333333333", "worker"),
      );
      expect((await ctx.call("GET", "/faces/review", undefined, viewer)).status).toBe(403);
      expect((await ctx.call("GET", "/faces/stats", undefined, viewer)).status).toBe(403);
      expect((await ctx.call("GET", "/faces/decided", undefined, viewer)).status).toBe(403);
      expect((await ctx.call("GET", "/faces/labels", undefined, worker)).status).toBe(403);
      expect((await ctx.call("GET", "/faces/learning-runs", undefined, viewer)).status).toBe(403);
      expect((await ctx.call("GET", "/faces/learning-runs", undefined, worker)).status).toBe(200);
      expect((await ctx.call("POST", "/faces/learning-runs", {}, worker)).status).toBe(403);
      expect(
        (
          await ctx.call(
            "POST",
            "/faces/detections",
            { model: MODEL, images: [{ sha256: SHA_A, faces: [] }] },
            worker,
          )
        ).status,
      ).toBe(403);
      expect((await ctx.call("GET", `/faces/queue?model=${MODEL}`, undefined, worker)).status).toBe(
        403,
      );
      expect((await ctx.call("GET", "/faces/review", undefined, null)).status).toBe(401);
    });
  });

  it("形の正しくない書き込みは断る", async () => {
    await withApi(async (ctx) => {
      await seed(ctx.c);
      expect(
        (
          await ctx.call("POST", "/faces/detections", {
            model: MODEL,
            images: [{ sha256: "xyz", faces: [] }],
          })
        ).status,
      ).toBe(400);
      expect((await ctx.call("GET", "/faces/queue")).status).toBe(400);
      expect((await ctx.call("GET", "/faces/labels?after=xyz")).status).toBe(400);
    });
  });
});
