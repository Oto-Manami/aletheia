// 大きいファイルを読みながら置く（設計書 決定記録 0091）
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  DriveFileStore,
  LocalFileStore,
  MemoryFileStore,
  putFromStream,
  rechunk,
} from "../src/index.ts";

const KIB = 256 * 1024;

/** 0 から順に数えたバイト列 */
function sample(size: number): Uint8Array {
  return Uint8Array.from({ length: size }, (_, i) => i % 251);
}

/** バイト列を、ばらばらの大きさの断片にして流す */
async function* pieces(bytes: Uint8Array, sizes = [1000, 70_000, 3, 300_000]) {
  let at = 0;
  for (let i = 0; at < bytes.byteLength; i++) {
    const n = sizes[i % sizes.length]!;
    yield await Promise.resolve(bytes.subarray(at, at + n));
    at += n;
  }
}

async function collect(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for await (const c of chunks) out.push(c.slice());
  return out;
}

describe("rechunk", () => {
  it("決まった大きさにまとめ直し、最後だけ短い", async () => {
    const bytes = sample(2 * KIB + 10);
    const out = await collect(rechunk(pieces(bytes), KIB, bytes.byteLength));
    expect(out.map((c) => c.byteLength)).toEqual([KIB, KIB, 10]);
    expect(Buffer.concat(out).equals(Buffer.from(bytes))).toBe(true);
  });

  it("合計が伝えられた大きさと違えば失敗する", async () => {
    const bytes = sample(1000);
    await expect(collect(rechunk(pieces(bytes), KIB, 999))).rejects.toThrow("大きい");
    await expect(collect(rechunk(pieces(bytes), KIB, 1001))).rejects.toThrow("小さい");
  });
});

describe("putFromStream", () => {
  it("putStream の無い保存先は、丸ごと読んで put する", async () => {
    const store = new MemoryFileStore();
    const bytes = sample(5000);
    const { key } = await putFromStream(
      store,
      ["_staging"],
      "a.mp4",
      pieces(bytes),
      5000,
      "video/mp4",
    );
    expect(Buffer.from(await store.get(key)).equals(Buffer.from(bytes))).toBe(true);
    await expect(
      putFromStream(store, ["_staging"], "b.mp4", pieces(bytes), 4000, "video/mp4"),
    ).rejects.toThrow();
  });

  it("手元のフォルダは読みながら書き、大きさが違えば書きかけを消す", async () => {
    const root = await mkdtemp(join(tmpdir(), "aletheia-stream-"));
    try {
      const store = new LocalFileStore(root);
      const bytes = sample(400_000);
      const { key } = await putFromStream(
        store,
        ["_staging", "d"],
        "a.mp4",
        pieces(bytes),
        400_000,
        "video/mp4",
      );
      expect((await readFile(join(root, key))).equals(Buffer.from(bytes))).toBe(true);
      await expect(
        putFromStream(store, ["_staging", "d"], "b.mp4", pieces(bytes), 500_000, "video/mp4"),
      ).rejects.toThrow("小さい");
      await expect(readFile(join(root, "_staging/d/b.mp4"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

/** Drive の再開可能なアップロードを真似る偽物。fail に入れた回の PUT は、半分だけ受け取って 503 を返す */
function fakeResumable(fail: Set<number> = new Set()) {
  let received = new Uint8Array(0);
  let total = 0;
  let puts = 0;
  const calls: string[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    await Promise.resolve();
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url,
    );
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    if (url.hostname === "oauth2.googleapis.com") {
      return Response.json({ access_token: "t", expires_in: 3600 });
    }
    if (url.pathname === "/drive/v3/files" && method === "GET") return Response.json({ files: [] });
    if (url.pathname === "/drive/v3/files" && method === "POST")
      return Response.json({ id: "folder-1" });
    if (url.searchParams.get("uploadType") === "resumable") {
      calls.push("start");
      total = Number(headers.get("x-upload-content-length"));
      expect(JSON.parse(init?.body as string)).toEqual({ name: "a.mp4", parents: ["folder-1"] });
      return new Response(null, {
        status: 200,
        headers: { location: "https://upload.test/session/1" },
      });
    }
    if (url.hostname === "upload.test" && method === "PUT") {
      expect(init?.redirect).toBe("manual");
      const range = headers.get("content-range")!;
      const status = () =>
        received.byteLength === 0
          ? new Response(null, { status: 308 })
          : new Response(null, {
              status: 308,
              headers: { range: `bytes=0-${received.byteLength - 1}` },
            });
      if (range.startsWith("bytes */")) {
        calls.push("status");
        return status();
      }
      puts++;
      const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range)!;
      const from = Number(m[1]);
      const body = init!.body as Uint8Array;
      expect(from).toBe(received.byteLength);
      calls.push(`put ${from}+${body.byteLength}`);
      const take = fail.has(puts) ? body.subarray(0, body.byteLength / 2) : body;
      const next = new Uint8Array(received.byteLength + take.byteLength);
      next.set(received);
      next.set(take, received.byteLength);
      received = next;
      if (fail.has(puts)) return new Response("busy", { status: 503 });
      if (received.byteLength === total) return Response.json({ id: "file-1" });
      return status();
    }
    throw new Error(`想定していない呼び出し: ${method} ${url.toString()}`);
  }) as typeof globalThis.fetch;
  return { fetch, calls, received: () => received };
}

function drive(fake: ReturnType<typeof fakeResumable>) {
  return new DriveFileStore({
    clientId: "c",
    clientSecret: "s",
    refreshToken: "r",
    rootFolderId: "root",
    fetch: fake.fetch,
    uploadChunkBytes: KIB,
  });
}

describe("Google Drive の再開可能なアップロード", () => {
  it("決まった大きさずつ送り、最後の断片で作ったファイルの ID を返す", async () => {
    const fake = fakeResumable();
    const bytes = sample(2 * KIB + 100);
    const { key } = await drive(fake).putStream(
      ["_staging"],
      "a.mp4",
      pieces(bytes),
      bytes.byteLength,
      "video/mp4",
    );
    expect(key).toBe("file-1");
    expect(fake.calls).toEqual([
      "start",
      `put 0+${KIB}`,
      `put ${KIB}+${KIB}`,
      `put ${2 * KIB}+100`,
    ]);
    expect(Buffer.from(fake.received()).equals(Buffer.from(bytes))).toBe(true);
  });

  it("断片が途中までしか届かなければ、届いた所を確かめて続きから送る", async () => {
    const fake = fakeResumable(new Set([2]));
    const bytes = sample(2 * KIB + 100);
    const { key } = await drive(fake).putStream(
      ["_staging"],
      "a.mp4",
      pieces(bytes),
      bytes.byteLength,
      "video/mp4",
    );
    expect(key).toBe("file-1");
    expect(fake.calls).toEqual([
      "start",
      `put 0+${KIB}`,
      `put ${KIB}+${KIB}`,
      "status",
      `put ${KIB + KIB / 2}+${KIB / 2}`,
      `put ${2 * KIB}+100`,
    ]);
    expect(Buffer.from(fake.received()).equals(Buffer.from(bytes))).toBe(true);
  }, 10_000);
});
