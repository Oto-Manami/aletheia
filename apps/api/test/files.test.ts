// ファイルの承認待ちへの保存と、承認・却下の後の移動
import sharp from "sharp";
import { createHash } from "node:crypto";
import { seed } from "@aletheia/db/testing/fixtures";
import { describe, expect, it, vi } from "vitest";
import type { StagedFile } from "../src/files.ts";
import { type Ctx, discordUser, tokenFor, withApi } from "./helpers.ts";

type Seed = Awaited<ReturnType<typeof seed>>;

const photo = new TextEncoder().encode("photo-bytes");
const photoSha = createHash("sha256").update(photo).digest("hex");

async function stage(ctx: Ctx, ref: string, index = 1, route = "discord"): Promise<StagedFile> {
  const res = await ctx.upload(
    `/files/staging?route=${encodeURIComponent(route)}&ref=${ref}&index=${index}&name=photo.jpg`,
    photo,
    "image/jpeg",
  );
  expect(res.status).toBe(201);
  return (await res.json()) as StagedFile;
}

async function intakeWith(ctx: Ctx, d: Seed, staged: StagedFile[], route = "discord") {
  const res = await ctx.call("POST", "/intake", {
    channel_key: "sns:test_account",
    external_id: "9001",
    route,
    captured_at: "2026-10-12T21:35:00+09:00",
    staged_files: staged,
    draft: {
      version: 1,
      post: {
        published_at: "2026-10-12T21:30:00+09:00",
        classification: "public",
      },
      assets: staged.map((s, i) => ({ ref: `a${i}`, media_type: "image", sha256: s.sha256 })),
      links: [{ from: "post", to_type: "entity", to_id: d.person, role: "author", origin: "rule" }],
    },
  });
  return ((await res.json()) as { id: string }).id;
}

describe("承認待ちへの保存", () => {
  it("受け取ったファイルを承認待ちの場所に置き、SHA-256 を返す", () =>
    withApi(async (ctx) => {
      const staged = await stage(ctx, "1001");
      expect(staged).toMatchObject({
        provider: "memory",
        sha256: photoSha,
        size: photo.byteLength,
        name: "photo.jpg",
      });
      expect(ctx.files.pathOf(staged.storage_key)).toBe("_staging/discord/1001_01.jpg");
    }));

  it("空のファイル・正しくない条件は断る", () =>
    withApi(async (ctx) => {
      expect(
        (
          await ctx.upload(
            "/files/staging?route=discord&ref=1&index=1&name=a.jpg",
            new Uint8Array(),
            "image/jpeg",
          )
        ).status,
      ).toBe(400);
      expect(
        (
          await ctx.upload(
            "/files/staging?route=nowhere&ref=1&index=1&name=a.jpg",
            photo,
            "image/jpeg",
          )
        ).status,
      ).toBe(400);
    }));
});

describe("承認・却下の後の移動", () => {
  it("承認すると、本来の場所へ移して原本として記録する", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      const res = await ctx.call("POST", `/intake/${id}/approve`, {});
      const body = (await res.json()) as { files: unknown; assetIds: Record<string, string> };
      expect(body.files).toEqual({ stored: 1, duplicates: 0, failed: [] });
      expect(ctx.files.pathOf(staged.storage_key)).toBe(
        "sns/test_account/2026-10/20261012-2130_9001_01.jpg",
      );
      const { rows } = await ctx.c.query(
        "select variant, provider, storage_key, sha256, verified_at is not null as verified from public.asset_files where asset_id = $1",
        [body.assetIds["a0"]],
      );
      expect(rows).toEqual([
        {
          variant: "original",
          provider: "memory",
          storage_key: staged.storage_key,
          sha256: photoSha,
          verified: true,
        },
      ]);
    }));

  it("別の経路から同じファイルが届いたら、却下の場所へ移す（二重に保存しない）", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const first = await stage(ctx, "1001");
      await ctx.call("POST", `/intake/${await intakeWith(ctx, d, [first])}/approve`, {});
      const second = await stage(ctx, "2002", 1, "archive:other");
      const id2 = await intakeWith(ctx, d, [second], "archive:other");
      const res = await ctx.call("POST", `/intake/${id2}/approve`, {});
      expect(((await res.json()) as { files: unknown }).files).toEqual({
        stored: 0,
        duplicates: 1,
        failed: [],
      });
      expect(ctx.files.pathOf(second.storage_key)).toBe(
        "_rejected/archive_other/duplicate_2002_01.jpg",
      );
    }));

  it("下書きの素材に無い画像（振り分けで選ばなかった画像）は、保存せずに消す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const kept = await stage(ctx, "3003", 1);
      const dropped = await ctx.upload(
        `/files/staging?route=discord&ref=3003&index=2&name=photo.jpg`,
        new TextEncoder().encode("選ばなかった画像"),
        "image/jpeg",
      );
      const droppedFile = (await dropped.json()) as StagedFile;
      const id = await intakeWith(ctx, d, [kept, droppedFile]);
      // 承認するときの下書きには、選んだ画像だけを残す（決定記録 0035・0037）
      const res = await ctx.call("POST", `/intake/${id}/approve`, {
        draft: {
          version: 1,
          post: { published_at: "2026-10-12T21:30:00+09:00", classification: "public" },
          assets: [{ ref: "a0", media_type: "image", sha256: kept.sha256 }],
          links: [
            { from: "post", to_type: "entity", to_id: d.person, role: "author", origin: "rule" },
          ],
        },
      });
      expect(((await res.json()) as { files: unknown }).files).toEqual({
        stored: 1,
        duplicates: 0,
        unselected: 1,
        failed: [],
      });
      expect(ctx.files.pathOf(droppedFile.storage_key)).toBeUndefined();
      expect(ctx.files.trashed.has(droppedFile.storage_key)).toBe(true);
      expect(ctx.files.files.size).toBe(1);
    }));

  it("情報源の設定がある情報源は、人が送った下書きでも、写っている人を付けた画像だけを保存する", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await ctx.c.query(
        `update public.channels set config = config || '{"chosen_images_only": true}'
          where key = 'sns:test_account'`,
      );
      const chosen = await stage(ctx, "4004", 1);
      const other = await ctx.upload(
        `/files/staging?route=discord&ref=4004&index=2&name=photo.jpg`,
        new TextEncoder().encode("写っていない画像"),
        "image/jpeg",
      );
      const otherFile = (await other.json()) as StagedFile;
      const res = await ctx.call("POST", "/intake", {
        channel_key: "sns:test_account",
        external_id: "4004",
        route: "discord",
        captured_at: "2026-10-12T21:35:00+09:00",
        staged_files: [chosen, otherFile],
        draft: {
          version: 1,
          post: { published_at: "2026-10-12T21:30:00+09:00", classification: "public" },
          assets: [
            { ref: "a0", media_type: "image", sha256: chosen.sha256 },
            { ref: "a1", media_type: "image", sha256: otherFile.sha256 },
            { ref: "body", media_type: "text", texts: [{ text_type: "body", content: "本文" }] },
          ],
          links: [
            {
              from: { asset: "a0" },
              to_type: "entity",
              to_id: d.person,
              role: "appears",
              origin: "human",
              confidence: 1,
            },
          ],
        },
      });
      const { id } = (await res.json()) as { id: string };
      // 承認の画面に、写っている人を付けた画像だけを保存することを知らせる（決定記録 0040）
      const detail = await ctx.call("GET", `/intake/${id}`);
      expect(((await detail.json()) as { chosen_images_only: boolean }).chosen_images_only).toBe(
        true,
      );
      const approved = await ctx.call("POST", `/intake/${id}/approve`, {});
      const body = (await approved.json()) as {
        counts: { assets: number };
        files: unknown;
        assetIds: Record<string, string>;
      };
      // 写っている人を付けた画像と本文は保存し、付けていない画像は保存せずに消す
      expect(Object.keys(body.assetIds).sort()).toEqual(["a0", "body"]);
      expect(body.files).toEqual({ stored: 1, duplicates: 0, unselected: 1, failed: [] });
      expect(ctx.files.pathOf(otherFile.storage_key)).toBeUndefined();
    }));

  it("情報源の設定がある情報源は、動画も写っている人を付けたものだけを保存し、表紙の画像も一緒に消す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      await ctx.c.query(
        `update public.channels set config = config || '{"chosen_images_only": true}'
          where key = 'sns:test_account'`,
      );
      const put = async (index: number, content: string, name: string, type: string) =>
        (await (
          await ctx.upload(
            `/files/staging?route=discord&ref=4104&index=${index}&name=${name}`,
            new TextEncoder().encode(content),
            type,
          )
        ).json()) as StagedFile;
      const v1 = await put(1, "写っている動画", "v1.mp4", "video/mp4");
      const p1 = await put(2, "写っている動画の表紙", "p1.jpg", "image/jpeg");
      const v2 = await put(3, "写っていない動画", "v2.mp4", "video/mp4");
      const p2 = await put(4, "写っていない動画の表紙", "p2.jpg", "image/jpeg");
      const res = await ctx.call("POST", "/intake", {
        channel_key: "sns:test_account",
        external_id: "4104",
        route: "discord",
        captured_at: "2026-10-12T21:35:00+09:00",
        staged_files: [v1, p1, v2, p2],
        draft: {
          version: 1,
          post: { published_at: "2026-10-12T21:30:00+09:00", classification: "public" },
          assets: [
            {
              ref: "v1",
              media_type: "video",
              sha256: v1.sha256,
              attributes: { poster_sha256: p1.sha256 },
            },
            {
              ref: "v2",
              media_type: "video",
              sha256: v2.sha256,
              attributes: { poster_sha256: p2.sha256 },
            },
          ],
          links: [
            {
              from: { asset: "v1" },
              to_type: "entity",
              to_id: d.person,
              role: "appears",
              origin: "human",
              confidence: 1,
            },
          ],
        },
      });
      const { id } = (await res.json()) as { id: string };
      const approved = await ctx.call("POST", `/intake/${id}/approve`, {});
      const body = (await approved.json()) as { files: unknown; assetIds: Record<string, string> };
      expect(Object.keys(body.assetIds)).toEqual(["v1"]);
      expect(body.files).toEqual({ stored: 2, duplicates: 0, unselected: 2, failed: [] });
      expect(ctx.files.trashed.has(v2.storage_key)).toBe(true);
      expect(ctx.files.trashed.has(p2.storage_key)).toBe(true);
      expect(ctx.files.pathOf(p1.storage_key)).toBe(
        "sns/test_account/2026-10/20261012-2130_4104_01_poster.jpg",
      );
    }));

  it("情報源の設定が無ければ、人が送った下書きの画像はすべて保存する", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "5005");
      const id = await intakeWith(ctx, d, [staged]);
      const detail = await ctx.call("GET", `/intake/${id}`);
      expect(((await detail.json()) as { chosen_images_only: boolean }).chosen_images_only).toBe(
        false,
      );
      const res = await ctx.call("POST", `/intake/${id}/approve`, {});
      expect(((await res.json()) as { files: unknown }).files).toEqual({
        stored: 1,
        duplicates: 0,
        failed: [],
      });
    }));

  it("却下しても、仮置きのファイルはそのまま置いておき、承認待ちに戻せる（決定記録 0043）", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      expect((await ctx.call("POST", `/intake/${id}/reject`, {})).status).toBe(200);
      expect(ctx.files.pathOf(staged.storage_key)).toBe("_staging/discord/1001_01.jpg");

      expect((await ctx.call("POST", `/intake/${id}/reopen`, {})).status).toBe(200);
      const detail = (await (await ctx.call("GET", `/intake/${id}`)).json()) as {
        item: { state: string; reviewed_at: string | null };
      };
      expect(detail.item).toMatchObject({ state: "pending", reviewed_at: null });
      // 承認待ちのものは戻せない
      expect((await ctx.call("POST", `/intake/${id}/reopen`, {})).status).toBe(409);
      // 戻したものは、そのまま承認でき、ファイルは本来の場所へ移る
      const approved = await ctx.call("POST", `/intake/${id}/approve`, {});
      expect(((await approved.json()) as { files: { stored: number } }).files.stored).toBe(1);
    }));

  it("却下したものは直近 10 件まで置き、押し出された古い下書きは仮置きのファイルごと消す", () =>
    withApi(async (ctx) => {
      await seed(ctx.c);
      const items: { id: string; key: string }[] = [];
      for (let n = 0; n < 11; n++) {
        const staged = await ctx.upload(
          `/files/staging?route=discord&ref=${6000 + n}&index=1&name=photo.jpg`,
          new TextEncoder().encode(`却下する画像 ${n}`),
          "image/jpeg",
        );
        const file = (await staged.json()) as StagedFile;
        const res = await ctx.call("POST", "/intake", {
          channel_key: "sns:test_account",
          external_id: String(6000 + n),
          route: "discord",
          captured_at: "2026-10-12T21:35:00+09:00",
          staged_files: [file],
          draft: {
            version: 1,
            post: { classification: "public" },
            assets: [{ ref: "a0", media_type: "image", sha256: file.sha256 }],
          },
        });
        items.push({ id: ((await res.json()) as { id: string }).id, key: file.storage_key });
      }
      for (const item of items) {
        expect((await ctx.call("POST", `/intake/${item.id}/reject`, {})).status).toBe(200);
      }
      await vi.waitFor(() => expect(ctx.files.files.has(items[0]!.key)).toBe(false));
      expect(ctx.files.files.has(items[1]!.key)).toBe(true);
      expect((await ctx.call("GET", `/intake/${items[0]!.id}`)).status).toBe(404);
      // 最も古いものは戻せない
      expect((await ctx.call("POST", `/intake/${items[0]!.id}/reopen`, {})).status).toBe(404);
      const list = (await (await ctx.call("GET", "/intake?state=rejected")).json()) as {
        items: unknown[];
      };
      expect(list.items).toHaveLength(10);
    }));

  it("却下したものを取り込み直すと、却下の前の仮置きのファイルを後から消す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const first = await stage(ctx, "7007");
      const id = await intakeWith(ctx, d, [first]);
      expect((await ctx.call("POST", `/intake/${id}/reject`, {})).status).toBe(200);
      const second = await ctx.upload(
        `/files/staging?route=discord&ref=7008&index=1&name=photo.jpg`,
        new TextEncoder().encode("取り込み直した画像"),
        "image/jpeg",
      );
      const secondFile = (await second.json()) as StagedFile;
      expect((await intakeWith(ctx, d, [secondFile])) === id).toBe(true);
      await vi.waitFor(() => expect(ctx.files.files.has(first.storage_key)).toBe(false));
      expect(ctx.files.files.has(secondFile.storage_key)).toBe(true);
    }));

  it("移動に失敗しても承認は取り消さず、失敗を返す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      ctx.files.files.delete(staged.storage_key);
      const res = await ctx.call("POST", `/intake/${id}/approve`, {});
      expect(res.status).toBe(200);
      const body = (await res.json()) as { files: { stored: number; failed: unknown[] } };
      expect(body.files.stored).toBe(0);
      expect(body.files.failed).toHaveLength(1);
      const { rows } = await ctx.c.query("select state from public.intake_items where id = $1", [
        id,
      ]);
      expect(rows).toEqual([{ state: "approved" }]);
    }));
});

describe("仮置きのファイルの確かめ（決定記録 0048）", () => {
  it("承認済みのファイル・別の経路のファイル・存在しないファイルを指す下書きは受け付けない", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      await ctx.call("POST", `/intake/${await intakeWith(ctx, d, [staged])}/approve`, {});
      const approvedPath = ctx.files.pathOf(staged.storage_key);
      expect(approvedPath).toMatch(/^sns\//);

      const post = (files: unknown[], route = "discord") =>
        ctx.call("POST", "/intake", {
          channel_key: "sns:test_account",
          external_id: "9100",
          route,
          captured_at: "2026-10-12T21:35:00+09:00",
          staged_files: files,
          draft: { version: 1, post: { published_at: "2026-10-12T21:30:00+09:00" } },
        });
      // 承認済みのファイル（攻撃: 言及なしにしてファイルを消させる・別の場所へ移させる）
      expect((await post([staged])).status).toBe(422);
      // 別の経路の仮置きのファイル
      const other = await stage(ctx, "1002", 1, "archive:other");
      expect((await post([other])).status).toBe(422);
      // 存在しないファイル・保存先の違い・形の誤り
      expect((await post([{ ...other, storage_key: "missing" }], "archive:other")).status).toBe(
        422,
      );
      expect((await post([{ ...other, provider: "drive" }], "archive:other")).status).toBe(422);
      expect((await post([{ storage_key: other.storage_key }], "archive:other")).status).toBe(400);
      // 承認済みのファイルは元の場所のまま
      expect(ctx.files.pathOf(staged.storage_key)).toBe(approvedPath);
      // 正しい経路なら受け付ける
      expect((await post([other], "archive:other")).status).toBe(201);
    }));

  it("取り込みの後に仮置きの場所から外れたファイルは、承認・言及なしでも触らない", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const kept = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [kept]);
      // 以前の取り込みで入った下書きや、手で動かしたファイル
      await ctx.files.move(kept.storage_key, ["blog", "2026-10"], "other.jpg");
      const res = await ctx.call("POST", `/intake/${id}/approve`, {});
      const body = (await res.json()) as { files: { stored: number; failed: { error: string }[] } };
      expect(body.files.stored).toBe(0);
      expect(body.files.failed.map((f) => f.error)).toEqual([
        "仮置きの場所にありません（触らずに残しました）",
      ]);
      expect(ctx.files.pathOf(kept.storage_key)).toBe("blog/2026-10/other.jpg");

      // 却下の置き場から押し出されて片付けるときも、仮置きの場所に無いものは消さない
      const { removeStagedFiles } = await import("../src/files.ts");
      const report = await removeStagedFiles(ctx.files, [kept]);
      expect(report.failed).toHaveLength(1);
      expect(ctx.files.pathOf(kept.storage_key)).toBe("blog/2026-10/other.jpg");
    }));
});

describe("ファイルの保存のやり直し", () => {
  it("承認の後に保存できなかったファイルを、投稿からやり直して保存する。何度やっても同じ", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      // 保存先の一時的な失敗
      vi.spyOn(ctx.files, "move").mockRejectedValueOnce(new Error("一時的な失敗"));
      const approved = (await (await ctx.call("POST", `/intake/${id}/approve`, {})).json()) as {
        postId: string;
        files: { stored: number; failed: unknown[] };
      };
      expect(approved.files.stored).toBe(0);
      expect(approved.files.failed).toHaveLength(1);
      expect(ctx.files.pathOf(staged.storage_key)).toBe("_staging/discord/1001_01.jpg");

      const retry = async () =>
        (await (await ctx.call("POST", `/posts/${approved.postId}/files/retry`, {})).json()) as {
          stored: number;
          failed: unknown[];
          missing: number;
        };
      expect(await retry()).toMatchObject({ stored: 1, failed: [], missing: 0 });
      expect(ctx.files.pathOf(staged.storage_key)).toBe(
        "sns/test_account/2026-10/20261012-2130_9001_01.jpg",
      );
      // もう一度やっても、保存済みのものは動かさず、失敗にもしない
      expect(await retry()).toMatchObject({ stored: 0, duplicates: 0, failed: [], missing: 0 });
      const { rows } = await ctx.c.query(
        "select count(*)::int as n from public.asset_files where storage_key = $1",
        [staged.storage_key],
      );
      expect(rows).toEqual([{ n: 1 }]);
    }));

  it("仮置きのファイルが無くなっていれば、原本の無い素材の数を返す。無い投稿は 404", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      ctx.files.files.delete(staged.storage_key);
      const { postId } = (await (await ctx.call("POST", `/intake/${id}/approve`, {})).json()) as {
        postId: string;
      };
      const res = await ctx.call("POST", `/posts/${postId}/files/retry`, {});
      expect(await res.json()).toMatchObject({ stored: 0, missing: 1 });
      expect(
        (await ctx.call("POST", "/posts/00000000-0000-4000-8000-000000000000/files/retry", {}))
          .status,
      ).toBe(404);
    }));
});

describe("下書きに付いた仮置きのファイルを見せる", () => {
  it("作業者には中身を返し、閲覧者・下書きに無いファイルには返さない", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1101");
      const id = await intakeWith(ctx, d, [staged]);

      const ok = await ctx.call("GET", `/intake/${id}/files/${staged.sha256}`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("content-type")).toBe("image/jpeg");
      // 保存したページ（ほかのサイトの HTML）を、API の場所のページとして動かさない
      expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
      expect(ok.headers.get("content-security-policy")).toContain("sandbox");
      expect(new Uint8Array(await ok.arrayBuffer())).toEqual(photo);

      const worker = await tokenFor(
        await discordUser(ctx.c, "77777777-7777-4777-8777-777777777777", "worker"),
      );
      expect(
        (await ctx.call("GET", `/intake/${id}/files/${staged.sha256}`, undefined, worker)).status,
      ).toBe(200);
      // 承認の前の素材は公開区分が決まっていないので、閲覧者には返さない
      const viewer = await tokenFor(
        await discordUser(ctx.c, "88888888-8888-4888-8888-888888888888", "viewer"),
      );
      expect(
        (await ctx.call("GET", `/intake/${id}/files/${staged.sha256}`, undefined, viewer)).status,
      ).toBe(403);
      expect(
        (await ctx.call("GET", `/intake/${id}/files/${staged.sha256}`, undefined, null)).status,
      ).toBe(401);

      // この下書きに記録の無いファイル（ほかの下書きのファイルなど）は返さない
      const other = "0".repeat(64);
      expect((await ctx.call("GET", `/intake/${id}/files/${other}`)).status).toBe(404);
      expect((await ctx.call("GET", `/intake/${id}/files/not-a-hash`)).status).toBe(400);
    }));
});

describe("承認の画面に出す縮めた画像", () => {
  it("?size=thumb なら、画像を縮めて返す。縮められないものは原本を返す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const big = new Uint8Array(
        await sharp({ create: { width: 2000, height: 1500, channels: 3, background: "#6688aa" } })
          .jpeg()
          .toBuffer(),
      );
      const res = await ctx.upload(
        "/files/staging?route=discord&ref=1201&index=1&name=big.jpg",
        big,
        "image/jpeg",
      );
      const real = (await res.json()) as StagedFile;
      const fake = await stage(ctx, "1202");
      const id = await intakeWith(ctx, d, [real, fake]);

      const thumb = await ctx.call("GET", `/intake/${id}/files/${real.sha256}?size=thumb`);
      expect(thumb.status).toBe(200);
      expect(thumb.headers.get("content-type")).toBe("image/webp");
      const meta = await sharp(Buffer.from(await thumb.arrayBuffer())).metadata();
      expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(480);
      // 画像として読めないものは、原本のまま
      const raw = await ctx.call("GET", `/intake/${id}/files/${fake.sha256}?size=thumb`);
      expect(new Uint8Array(await raw.arrayBuffer())).toEqual(photo);
    }));
});

describe("どの下書きにも紐付いていない仮置きのファイルの片付け（Issue #71）", () => {
  it("紐付いていない古いものだけをごみ箱に移し、下書きが指すもの・置いたばかりのものは残す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const { cleanupStaging } = await import("../src/staging-cleanup.ts");
      const kept = await stage(ctx, "1001");
      await intakeWith(ctx, d, [kept]);
      const orphan = await stage(ctx, "1002", 1, "fetch");
      const fresh = await stage(ctx, "1003");
      // 置いた日時をずらす（kept と orphan は 10 日前、fresh は 1 日前）
      const at = (key: string, iso: string) => {
        ctx.files.files.get(key)!.createdAt = iso;
      };
      at(kept.storage_key, "2026-11-10T00:00:00.000Z");
      at(orphan.storage_key, "2026-11-10T00:00:00.000Z");
      at(fresh.storage_key, "2026-11-19T00:00:00.000Z");

      const r = await cleanupStaging(ctx.db, ctx.files, {
        now: () => Date.parse("2026-11-20T00:00:00.000Z"),
        olderThanDays: 7,
      });
      expect(r).toEqual({ checked: 3, trashed: 1, recent: 1, failed: 0 });
      expect(ctx.files.trashed.has(orphan.storage_key)).toBe(true);
      expect(ctx.files.pathOf(kept.storage_key)).toBe("_staging/discord/1001_01.jpg");
      expect(ctx.files.pathOf(fresh.storage_key)).toBeDefined();
    }));

  it("承認の後に保存できなかったファイル（やり直しに使う）も、下書きが指すので残す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const { cleanupStaging } = await import("../src/staging-cleanup.ts");
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      vi.spyOn(ctx.files, "move").mockRejectedValueOnce(new Error("一時的な失敗"));
      await ctx.call("POST", `/intake/${id}/approve`, {});
      ctx.files.files.get(staged.storage_key)!.createdAt = "2026-01-01T00:00:00.000Z";
      const r = await cleanupStaging(ctx.db, ctx.files, {
        now: () => Date.parse("2026-11-20T00:00:00.000Z"),
      });
      expect(r.trashed).toBe(0);
      expect(ctx.files.pathOf(staged.storage_key)).toBe("_staging/discord/1001_01.jpg");
    }));
});

describe("承認の取り消し（決定記録 0075）", () => {
  it("承認で足したものを外し、ファイルを仮置きの場所へ戻す。もう一度承認できる", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      const approved = (await (await ctx.call("POST", `/intake/${id}/approve`, {})).json()) as {
        postId: string;
      };
      const detail = (await (await ctx.call("GET", `/intake/${id}`)).json()) as {
        undoable: boolean;
      };
      expect(detail.undoable).toBe(true);

      const res = await ctx.call("POST", `/intake/${id}/undo-approve`, {});
      expect(res.status).toBe(200);
      expect(((await res.json()) as { files: { restaged: number } }).files.restaged).toBe(1);
      const { rows: posts } = await ctx.c.query("select id from public.posts where id = $1", [
        approved.postId,
      ]);
      expect(posts).toHaveLength(0);
      const { rows: links } = await ctx.c.query(
        "select id from public.links where from_type = 'post' and from_id = $1",
        [approved.postId],
      );
      expect(links).toHaveLength(0);
      const after = (await (await ctx.call("GET", `/intake/${id}`)).json()) as {
        item: { state: string; reviewed_at: string | null; applied: unknown };
        undoable: boolean;
      };
      expect(after.item).toMatchObject({ state: "pending", reviewed_at: null, applied: null });
      expect(after.undoable).toBe(false);
      expect(ctx.files.pathOf(staged.storage_key)).toBe("_staging/discord/1001_01.jpg");
      // 承認待ちのものは取り消せない
      expect((await ctx.call("POST", `/intake/${id}/undo-approve`, {})).status).toBe(409);

      // もう一度承認すると、ファイルは本来の場所へ移る
      const again = await ctx.call("POST", `/intake/${id}/approve`, {});
      expect(((await again.json()) as { files: { stored: number } }).files.stored).toBe(1);
    }));

  it("承認の後に人が足した紐付けがあれば取り消さない", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      const approved = (await (await ctx.call("POST", `/intake/${id}/approve`, {})).json()) as {
        assetIds: Record<string, string>;
      };
      await ctx.c.query(
        `insert into public.links (from_type, from_id, to_type, to_id, role, origin)
         values ('asset', $1, 'entity', $2, 'depicts', 'human')`,
        [approved.assetIds["a0"], d.person],
      );
      const res = await ctx.call("POST", `/intake/${id}/undo-approve`, {});
      expect(res.status).toBe(409);
      expect(((await res.json()) as { code: string }).code).toBe("cannot_undo");
    }));

  it("作業者は取り消せない（運営者だけ）", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      expect((await ctx.call("POST", `/intake/${id}/approve`, {})).status).toBe(200);
      const worker = await tokenFor(
        await discordUser(ctx.c, "77777777-7777-4777-8777-777777777777", "worker"),
      );
      expect((await ctx.call("POST", `/intake/${id}/undo-approve`, {}, worker)).status).toBe(403);
    }));

  it("取り消しの記録が無い承認（取り消しを入れる前の承認）は取り消せない", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const staged = await stage(ctx, "1001");
      const id = await intakeWith(ctx, d, [staged]);
      expect((await ctx.call("POST", `/intake/${id}/approve`, {})).status).toBe(200);
      await ctx.c.query("update public.intake_items set applied = null where id = $1", [id]);
      const res = await ctx.call("POST", `/intake/${id}/undo-approve`, {});
      expect(res.status).toBe(409);
    }));
});

describe("承認の取り消しで、素材にしなかった画像も戻す（決定記録 0089）", () => {
  /** 情報源の設定で、写っている人を付けた画像だけを素材にする下書き（a0 に本人、a1 は付けない） */
  async function chosenOnly(ctx: Ctx, d: Seed) {
    await ctx.c.query(
      `update public.channels set config = config || '{"chosen_images_only": true}'
        where key = 'sns:test_account'`,
    );
    const chosen = await stage(ctx, "4004", 1);
    const other = (await (
      await ctx.upload(
        `/files/staging?route=discord&ref=4004&index=2&name=other.jpg`,
        new TextEncoder().encode("写っていない画像"),
        "image/jpeg",
      )
    ).json()) as StagedFile;
    const res = await ctx.call("POST", "/intake", {
      channel_key: "sns:test_account",
      external_id: "4004",
      route: "discord",
      captured_at: "2026-10-12T21:35:00+09:00",
      staged_files: [chosen, other],
      draft: {
        version: 1,
        post: { published_at: "2026-10-12T21:30:00+09:00", classification: "public" },
        assets: [
          { ref: "a0", media_type: "image", sha256: chosen.sha256 },
          {
            ref: "a1",
            media_type: "image",
            sha256: other.sha256,
            attributes: { source_url: "https://example.com/other.jpg" },
          },
        ],
        links: [
          {
            from: { asset: "a0" },
            to_type: "entity",
            to_id: d.person,
            role: "appears",
            origin: "human",
            confidence: 1,
          },
        ],
      },
    });
    const { id } = (await res.json()) as { id: string };
    const approved = await ctx.call("POST", `/intake/${id}/approve`, {});
    expect(((await approved.json()) as { files: { unselected: number } }).files.unselected).toBe(1);
    expect(ctx.files.trashed.has(other.storage_key)).toBe(true);
    return { id, chosen, other };
  }

  type Detail = {
    item: { draft: { assets: { ref: string; sha256?: string; attributes?: unknown }[] } };
    dropped_images: number;
  };

  it("外す前の下書きに戻し、ごみ箱のファイルを仮置きの場所へ戻す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const { id, other } = await chosenOnly(ctx, d);
      const res = await ctx.call("POST", `/intake/${id}/undo-approve`, {});
      expect(res.status).toBe(200);
      expect(ctx.files.pathOf(other.storage_key)).toBe("_staging/discord/4004_02.jpg");
      const detail = (await (await ctx.call("GET", `/intake/${id}`)).json()) as Detail;
      // 元の素材の情報（取得元の URL など）のまま戻る
      expect(detail.item.draft.assets).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            ref: "a1",
            sha256: other.sha256,
            attributes: { source_url: "https://example.com/other.jpg" },
          }),
        ]),
      );
      expect(detail.dropped_images).toBe(0);
    }));

  it("記録の無い前の承認は、仮置きのファイルの情報から素材を戻す", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const { id, other } = await chosenOnly(ctx, d);
      await ctx.c.query(
        "update public.intake_items set applied = applied - 'draft_before' where id = $1",
        [id],
      );
      const res = await ctx.call("POST", `/intake/${id}/undo-approve`, {});
      expect(((await res.json()) as { images: unknown }).images).toEqual({
        restored: 1,
        missing: 0,
      });
      const detail = (await (await ctx.call("GET", `/intake/${id}`)).json()) as Detail;
      expect(detail.item.draft.assets.map((a) => a.ref)).toEqual(["a0", "image-1"]);
      expect(detail.item.draft.assets[1]).toMatchObject({
        media_type: "image",
        sha256: other.sha256,
        mime_type: "image/jpeg",
        original_filename: "other.jpg",
      });
      expect(ctx.files.pathOf(other.storage_key)).toBe("_staging/discord/4004_02.jpg");
    }));

  it("取り消した後に画像が欠けている下書きは、承認の画面から戻せる。ごみ箱からも消えたものは数えて知らせる", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const { id } = await chosenOnly(ctx, d);
      // 前の版の取り消し（下書きもファイルも戻さない）で承認待ちに戻ったものと同じ状態にする
      await ctx.c.query(
        "update public.intake_items set applied = applied - 'draft_before' where id = $1",
        [id],
      );
      const undo = await import("@aletheia/intake");
      await undo.undoApproval(ctx.db, id);
      let detail = (await (await ctx.call("GET", `/intake/${id}`)).json()) as Detail;
      expect(detail.dropped_images).toBe(1);

      ctx.files.emptyTrash();
      const res = await ctx.call("POST", `/intake/${id}/restore-images`, {});
      expect(await res.json()).toEqual({ restored: 0, missing: 1 });
      detail = (await (await ctx.call("GET", `/intake/${id}`)).json()) as Detail;
      expect(detail.item.draft.assets.map((a) => a.ref)).toEqual(["a0"]);
    }));

  it("戻せるのは承認待ち・保留の下書きだけ", () =>
    withApi(async (ctx) => {
      const d = await seed(ctx.c);
      const { id } = await chosenOnly(ctx, d);
      expect((await ctx.call("POST", `/intake/${id}/restore-images`, {})).status).toBe(409);
    }));
});
