// 動画を必要な所だけ読む（設計書 決定記録 0097）。動画は架空のもの（数字の並び）
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { seed } from "@aletheia/db/testing/fixtures";
import { insert } from "@aletheia/db/testing/sql";
import { MemoryFileStore } from "@aletheia/storage";
import { describe, expect, it } from "vitest";
import { mediaToken, parseRange, readMediaToken } from "../src/media-stream.ts";
import { type Ctx, discordUser, SERVICE_TOKEN, tokenFor, withApi } from "./helpers.ts";

const BYTES = new Uint8Array(1000).map((_, i) => i % 251);
const ID = "11111111-1111-4111-8111-111111111111";

async function storedVideo(ctx: Ctx): Promise<string> {
  const d = await seed(ctx.c);
  const { key } = await ctx.files.put(["x"], "v.mp4", BYTES, "video/mp4");
  const { rows } = await ctx.c.query<{ external_id: string }>(
    `update public.posts set published_at = '2026-12-01T12:00:00+09:00' where id = $1
     returning external_id`,
    [d.freePost.post],
  );
  expect(rows).toHaveLength(1);
  const asset = await insert(ctx.c, "public.assets", {
    post_id: d.freePost.post,
    position: 7,
    media_type: "video",
    mime_type: "video/mp4",
    classification: "private",
  });
  await insert(ctx.c, "public.asset_files", {
    asset_id: asset,
    variant: "original",
    provider: "memory",
    storage_key: key,
    byte_size: BYTES.byteLength,
    classification: "private",
  });
  return asset;
}

const urlOf = async (ctx: Ctx, asset: string, token?: string) => {
  const res = await ctx.call("GET", `/assets/${asset}/media-url`, undefined, token);
  expect(res.status).toBe(200);
  return ((await res.json()) as { path: string }).path;
};

describe("期限つきの住所", () => {
  it("署名が正しく、期限の中のものだけを通す。同じ刻みの中では同じ住所になる", () => {
    const now = Date.parse("2026-12-28T00:10:00Z");
    const { token } = mediaToken("secret", ID, now);
    expect(mediaToken("secret", ID, now + 5 * 60_000).token).toBe(token);
    expect(readMediaToken("secret", token, now)).toBe(ID);
    expect(readMediaToken("secret", token, now + 7 * 3600_000)).toBeNull();
    expect(readMediaToken("other", token, now)).toBeNull();
    const [, expires, sign] = token.split(".");
    const swapped = `22222222-2222-4222-8222-222222222222.${expires}.${sign}`;
    expect(readMediaToken("secret", swapped, now)).toBeNull();
    expect(readMediaToken("secret", `${ID}.${Number(expires) + 9999}.${sign}`, now)).toBeNull();
    for (const bad of ["", "a.b.c", `${token}.x`]) {
      expect(readMediaToken("secret", bad, now)).toBeNull();
    }
  });

  it("範囲の指定を読む", () => {
    expect(parseRange(undefined, 1000)).toBe("none");
    expect(parseRange("bytes=0-", 1000)).toEqual({ start: 0, end: 999 });
    expect(parseRange("bytes=100-199", 1000)).toEqual({ start: 100, end: 199 });
    expect(parseRange("bytes=900-5000", 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange("bytes=-10", 1000)).toEqual({ start: 990, end: 999 });
    expect(parseRange("bytes=1000-", 1000)).toBe("invalid");
    expect(parseRange("bytes=0-1,5-6", 1000)).toBe("none");
  });
});

describe("動画の中身", () => {
  it("ログインのトークンなしで、指定した所だけを返す", async () => {
    await withApi(async (ctx) => {
      const asset = await storedVideo(ctx);
      const viewer = await tokenFor(
        await discordUser(ctx.c, "22222222-0000-4000-8000-000000000001", "viewer"),
      );
      const path = await urlOf(ctx, asset, viewer);
      const part = await ctx.app.request(path, { headers: { range: "bytes=100-299" } });
      expect(part.status).toBe(206);
      expect(part.headers.get("content-range")).toBe("bytes 100-299/1000");
      expect(part.headers.get("content-length")).toBe("200");
      expect(new Uint8Array(await part.arrayBuffer())).toEqual(BYTES.slice(100, 300));

      const all = await ctx.app.request(path);
      expect(all.status).toBe(200);
      expect(all.headers.get("accept-ranges")).toBe("bytes");
      expect(new Uint8Array(await all.arrayBuffer())).toEqual(BYTES);

      const over = await ctx.app.request(path, { headers: { range: "bytes=1000-" } });
      expect([over.status, over.headers.get("content-range")]).toEqual([416, "bytes */1000"]);
      const head = await ctx.app.request(path, { method: "HEAD" });
      expect([head.status, head.headers.get("content-length")]).toEqual([200, "1000"]);
    });
  });

  it("住所の署名が違えば 401、ログインしていなければ住所を渡さない、動画でない素材は 404", async () => {
    await withApi(async (ctx) => {
      const asset = await storedVideo(ctx);
      const { token } = mediaToken("wrong-secret", asset);
      expect((await ctx.app.request(`/media/${token}`)).status).toBe(401);
      // 期限の切れた住所
      const old = mediaToken(SERVICE_TOKEN, asset, Date.now() - 24 * 3600_000);
      expect((await ctx.app.request(`/media/${old.token}`)).status).toBe(401);
      const noLogin = await ctx.call("GET", `/assets/${asset}/media-url`, undefined, null);
      expect(noLogin.status).toBe(401);
      expect((await ctx.call("GET", `/assets/${ID}/media-url`)).status).toBe(404);
    });
  });

  it("この機械の控えに同じ大きさのファイルがあれば、保存先を読まずにそこから返す", async () => {
    const mirrorDir = await mkdtemp(join(tmpdir(), "mirror-"));
    try {
      await withApi(
        async (ctx) => {
          const asset = await storedVideo(ctx);
          const { rows } = await ctx.c.query<{ external_id: string }>(
            `select p.external_id from public.posts p join public.assets a on a.post_id = p.id
             where a.id = $1`,
            [asset],
          );
          const path = await urlOf(ctx, asset);
          const read = async () => {
            const res = await ctx.app.request(path, { headers: { range: "bytes=0-4" } });
            return [...new Uint8Array(await res.arrayBuffer())];
          };
          const folder = join(mirrorDir, "sns", "test_account", "2026-12");
          const name = `20261201-1200_${rows[0]!.external_id}_07.mp4`;
          await mkdir(folder, { recursive: true });
          // 大きさの違うもの（古い写しなど）は使わない
          await writeFile(join(folder, name), new Uint8Array(10).fill(9));
          expect(await read()).toEqual([0, 1, 2, 3, 4]);
          await writeFile(join(folder, name), new Uint8Array(1000).fill(9));
          expect(await read()).toEqual([9, 9, 9, 9, 9]);
          // 途中で控えから消えたら、保存先に戻る
          await rm(join(folder, name));
          expect(await read()).toEqual([0, 1, 2, 3, 4]);
        },
        { mirrorDir },
      );
    } finally {
      await rm(mirrorDir, { recursive: true, force: true });
    }
  });

  it("保存先のファイルが記録より小さければ、途中で切れた動画を返さない", async () => {
    await withApi(async (ctx) => {
      const asset = await storedVideo(ctx);
      const file = [...ctx.files.files.values()][0]!;
      file.bytes = file.bytes.slice(0, 500);
      const path = await urlOf(ctx, asset);
      expect((await ctx.app.request(path)).status).toBe(502);
      expect(ctx.files).toBeInstanceOf(MemoryFileStore);
    });
  });
});
