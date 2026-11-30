import { describe, expect, it } from "vitest";
import { presignUrl, R2Error, R2FileStore, signHeaders } from "../src/index.ts";

// AWS の文書にある署名の例（架空の鍵）
const EXAMPLE = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  region: "us-east-1",
  service: "s3",
  now: new Date("2013-05-24T00:00:00Z"),
  host: "examplebucket.s3.amazonaws.com",
};

describe("署名（AWS Signature Version 4）", () => {
  it("ヘッダーの署名が、文書の例と一致する", () => {
    const headers = signHeaders({
      ...EXAMPLE,
      method: "GET",
      path: "/test.txt",
      headers: { range: "bytes=0-9" },
      payloadHash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    });
    expect(headers.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
    expect(headers).not.toHaveProperty("host");
  });

  it("期限つきの URL の署名が、文書の例と一致する", () => {
    const url = presignUrl({ ...EXAMPLE, method: "GET", path: "/test.txt" }, 86400);
    expect(new URL(url).searchParams.get("X-Amz-Signature")).toBe(
      "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });
});

interface Obj {
  bytes: Uint8Array;
  contentType: string;
  lastModified: string;
}

/** R2 の S3 互換 API の一部を真似る。署名の中身は確かめず、付いているかだけ見る */
function fakeR2() {
  const objects = new Map<string, Obj>();
  const calls: { method: string; url: string }[] = [];
  const xmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const handle = (input: string, init?: RequestInit): Response => {
    const url = new URL(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url: url.toString() });
    const headers = new Headers(init?.headers);
    if (!headers.get("authorization")?.startsWith("AWS4-HMAC-SHA256 Credential=key-id/")) {
      return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    }
    const [, bucket, ...rest] = url.pathname.split("/");
    if (bucket !== "thumbs") {
      return new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
    }
    const key = rest.map(decodeURIComponent).join("/");
    if (method === "GET" && key === "") {
      const prefix = url.searchParams.get("prefix") ?? "";
      const delimiter = url.searchParams.get("delimiter");
      const contents: string[] = [];
      const prefixes = new Set<string>();
      for (const [k, o] of [...objects].sort(([a], [b]) => (a < b ? -1 : 1))) {
        if (!k.startsWith(prefix)) continue;
        const tail = k.slice(prefix.length);
        if (delimiter && tail.includes(delimiter)) {
          prefixes.add(prefix + tail.slice(0, tail.indexOf(delimiter) + 1));
        } else {
          contents.push(
            `<Contents><Key>${xmlEscape(k)}</Key><LastModified>${o.lastModified}</LastModified></Contents>`,
          );
        }
      }
      const common = [...prefixes].map(
        (p) => `<CommonPrefixes><Prefix>${xmlEscape(p)}</Prefix></CommonPrefixes>`,
      );
      return new Response(
        `<ListBucketResult><IsTruncated>false</IsTruncated>${contents.join("")}${common.join("")}</ListBucketResult>`,
      );
    }
    if (method === "PUT") {
      const source = headers.get("x-amz-copy-source");
      if (source) {
        const from = source.split("/").slice(2).map(decodeURIComponent).join("/");
        const o = objects.get(from);
        if (!o) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
        objects.set(key, { ...o });
        return new Response("<CopyObjectResult/>");
      }
      objects.set(key, {
        bytes: new Uint8Array(init?.body as ArrayBufferLike),
        contentType: headers.get("content-type") ?? "",
        lastModified: "2026-12-01T00:00:00.000Z",
      });
      return new Response(null, { status: 200 });
    }
    const o = objects.get(key);
    if (method === "DELETE") {
      objects.delete(key);
      return new Response(null, { status: 204 });
    }
    if (!o) return new Response("<Error><Code>NoSuchKey</Code></Error>", { status: 404 });
    if (method === "HEAD") return new Response(null, { status: 200 });
    return new Response(o.bytes);
  };
  const fn = (input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(handle(input instanceof Request ? input.url : input.toString(), init));
  return { objects, calls, fetch: fn };
}

function r2(fake: ReturnType<typeof fakeR2>, bucket = "thumbs") {
  return new R2FileStore({
    accountId: "account",
    accessKeyId: "key-id",
    secretAccessKey: "secret",
    bucket,
    fetch: fake.fetch,
    now: () => new Date("2026-12-01T00:00:00Z"),
  });
}

const bytes = new TextEncoder().encode("image-bytes");

describe("R2", () => {
  it("置いて、読んで、移して、消せる。場所がそのまま ID", async () => {
    const fake = fakeR2();
    const store = r2(fake);
    const { key } = await store.put(["_thumbnails", "ab"], "x.webp", bytes, "image/webp");
    expect(key).toBe("_thumbnails/ab/x.webp");
    expect(fake.objects.get(key)?.contentType).toBe("image/webp");
    expect(fake.calls[0]!.url).toBe(
      "https://account.r2.cloudflarestorage.com/thumbs/_thumbnails/ab/x.webp",
    );
    expect(new TextDecoder().decode(await store.get(key))).toBe("image-bytes");
    expect(await store.locate(key)).toEqual(["_thumbnails", "ab"]);

    const moved = await store.move(key, ["blog", "2026-12"], "y z.webp");
    expect(moved.key).toBe("blog/2026-12/y z.webp");
    expect(fake.objects.has(key)).toBe(false);
    expect(await store.locate(key)).toBeNull();
    expect(new TextDecoder().decode(await store.get(moved.key))).toBe("image-bytes");

    await store.trash(moved.key);
    expect(fake.objects.size).toBe(0);
    await store.remove(moved.key); // 無くても失敗にしない
  });

  it("無いファイル・許されていないバケットは、R2Error で失敗する", async () => {
    const fake = fakeR2();
    await expect(r2(fake).get("missing")).rejects.toThrow(R2Error);
    await expect(r2(fake, "other").put([], "a.jpg", bytes, "image/jpeg")).rejects.toThrow(
      "AccessDenied",
    );
  });

  it("空・. ・.. の名前は使えない", async () => {
    const store = r2(fakeR2());
    await expect(store.put(["a", ".."], "b", bytes, "x")).rejects.toThrow("使えない名前");
    await expect(store.put(["a"], "", bytes, "x")).rejects.toThrow("使えない名前");
  });

  it("フォルダの直下のフォルダ・ファイルを一覧し、フォルダを中身ごと消せる", async () => {
    const fake = fakeR2();
    const store = r2(fake);
    await store.put(["_backup", "db", "2026-10-01"], "a.gz", bytes, "application/gzip");
    await store.put(["_backup", "db", "2026-10-01"], "b.gz", bytes, "application/gzip");
    await store.put(["_backup", "db", "2026-10-02"], "a.gz", bytes, "application/gzip");
    await store.put(["_backup", "db"], "loose.txt", bytes, "text/plain");
    expect(await store.listFolders(["_backup", "db"])).toEqual([
      { name: "2026-10-01", key: "_backup/db/2026-10-01" },
      { name: "2026-10-02", key: "_backup/db/2026-10-02" },
    ]);
    expect(await store.listFiles(["_backup", "db"])).toEqual([
      { key: "_backup/db/loose.txt", name: "loose.txt", createdAt: "2026-12-01T00:00:00.000Z" },
    ]);
    await store.trashFolder("_backup/db/2026-10-01");
    expect((await store.listFolders(["_backup", "db"])).map((f) => f.name)).toEqual(["2026-10-02"]);
    expect(fake.objects.has("_backup/db/loose.txt")).toBe(true);
  });

  it("期限つきの URL は、バケットの中の場所を指し、期限を 1 秒〜7 日に収める", () => {
    const store = r2(fakeR2());
    const url = new URL(store.presignGet("_thumbnails/ab/x.webp", 600));
    expect(url.origin + url.pathname).toBe(
      "https://account.r2.cloudflarestorage.com/thumbs/_thumbnails/ab/x.webp",
    );
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    expect(url.searchParams.get("X-Amz-Credential")).toBe("key-id/20261201/auto/s3/aws4_request");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.toString()).not.toContain("secret");
    expect(new URL(store.presignGet("k", 10 ** 9)).searchParams.get("X-Amz-Expires")).toBe(
      "604800",
    );
    // 同じ時刻に署名すれば、同じ URL になる
    const at = new Date("2026-12-01T09:30:00Z");
    expect(store.presignGet("k", 600, at)).toBe(store.presignGet("k", 600, at));
    expect(new URL(store.presignGet("k", 600, at)).searchParams.get("X-Amz-Date")).toBe(
      "20261201T093000Z",
    );
  });
});
