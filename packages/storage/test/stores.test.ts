import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DriveFileStore, type FileStore, LocalFileStore, MemoryFileStore } from "../src/index.ts";

const bytes = new TextEncoder().encode("image-bytes");

describe("手元のフォルダ", () => {
  it("置いて、移して、読める。保存先の外は指せない", async () => {
    const root = await mkdtemp(join(tmpdir(), "aletheia-storage-"));
    try {
      const store: FileStore = new LocalFileStore(root);
      const { key } = await store.put(["_staging", "discord"], "1_01.jpg", bytes, "image/jpeg");
      expect(key).toBe("_staging/discord/1_01.jpg");
      const moved = await store.move(key, ["message", "m", "2026-10"], "x_01.jpg");
      expect(moved.key).toBe("message/m/2026-10/x_01.jpg");
      expect(new TextDecoder().decode(await store.get(moved.key))).toBe("image-bytes");
      await expect(store.get("../outside")).rejects.toThrow();
      expect(await store.locate(moved.key)).toEqual(["message", "m", "2026-10"]);
      expect(await store.locate("../outside")).toBeNull();
      await store.trash(moved.key);
      expect(await store.locate(moved.key)).toBeNull();
      expect(await store.locate(`.trash/${moved.key}`)).toEqual([
        ".trash",
        "message",
        "m",
        "2026-10",
      ]);
      // ごみ箱から元の場所に戻せる（決定記録 0089）
      expect(await store.untrash!(moved.key)).toBe(true);
      expect(await store.locate(moved.key)).toEqual(["message", "m", "2026-10"]);
      expect(await store.untrash!(moved.key)).toBe(false);
      await store.trash(moved.key);
      await store.remove(`.trash/${moved.key}`);
      await expect(store.get(`.trash/${moved.key}`)).rejects.toThrow();
      await store.remove(moved.key);
      // 同じ名前のファイルは上書きしない
      await store.put(["a"], "b.jpg", bytes, "image/jpeg");
      await expect(store.put(["a"], "b.jpg", bytes, "image/jpeg")).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("メモリ", () => {
  it("移しても ID は変わらない", async () => {
    const store = new MemoryFileStore();
    const { key } = await store.put(["a"], "b.jpg", bytes, "image/jpeg");
    expect((await store.move(key, ["c"], "d.jpg")).key).toBe(key);
    expect(store.pathOf(key)).toBe("c/d.jpg");
    expect(await store.locate(key)).toEqual(["c"]);
    await store.trash(key);
    expect(await store.locate(key)).toBeNull();
    expect(store.trashed.has(key)).toBe(true);
    // ごみ箱から戻すと、元の場所と中身に戻る。ごみ箱を空にした後は戻せない
    expect(await store.untrash(key)).toBe(true);
    expect(store.pathOf(key)).toBe("c/d.jpg");
    expect(store.trashed.has(key)).toBe(false);
    await store.trash(key);
    store.emptyTrash();
    expect(await store.untrash(key)).toBe(false);
  });

  it("フォルダの直下のファイルを、置いた日時つきで一覧する", async () => {
    const store = new MemoryFileStore();
    store.now = () => new Date("2026-11-01T00:00:00Z");
    const a = await store.put(["_staging", "fetch"], "a.jpg", bytes, "image/jpeg");
    await store.put(["_staging", "fetch", "sub"], "b.jpg", bytes, "image/jpeg");
    await store.put(["_staging"], "c.jpg", bytes, "image/jpeg");
    expect(await store.listFiles(["_staging", "fetch"])).toEqual([
      { key: a.key, name: "a.jpg", createdAt: "2026-11-01T00:00:00.000Z" },
    ]);
  });

  it("フォルダを一覧し、中身ごとごみ箱に移せる", async () => {
    const store = new MemoryFileStore();
    await store.put(["b", "2026-10-01"], "x.gz", bytes, "application/gzip");
    await store.put(["b", "2026-10-02"], "x.gz", bytes, "application/gzip");
    await store.put(["b"], "loose.txt", bytes, "text/plain");
    expect(await store.listFolders(["b"])).toEqual([
      { name: "2026-10-01", key: "b/2026-10-01" },
      { name: "2026-10-02", key: "b/2026-10-02" },
    ]);
    await store.trashFolder("b/2026-10-01");
    expect((await store.listFolders(["b"])).map((f) => f.name)).toEqual(["2026-10-02"]);
  });
});

interface Call {
  method: string;
  url: string;
  body: string;
}

/** Drive の動きを真似る偽物 */
function fakeDrive() {
  const calls: Call[] = [];
  const folders = new Map<string, string>(); // "parent/name" → id
  const folderMeta = new Map<string, { name: string; parent: string | null }>(); // id → 名前と親
  const parents = new Map<string, string[]>(); // file id → parents
  const fileNames = new Map<string, string>(); // file id → name
  const trashed = new Set<string>();
  let seq = 0;
  let tokens = 0;
  const fetchImpl: typeof fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    const method = init.method ?? "GET";
    const body =
      init.body instanceof Blob
        ? await init.body.text()
        : typeof init.body === "string"
          ? init.body
          : init.body instanceof URLSearchParams
            ? init.body.toString()
            : "";
    calls.push({ method, url: url.toString(), body });
    const json = (value: unknown, status = 200) =>
      new Response(JSON.stringify(value), {
        status,
        headers: { "content-type": "application/json" },
      });

    if (url.hostname === "oauth2.googleapis.com") {
      tokens++;
      return json({ access_token: `token-${tokens}`, expires_in: 3600 });
    }
    if (method === "GET" && url.pathname === "/drive/v3/files") {
      const q = url.searchParams.get("q") ?? "";
      const name = /name = '([^']*)'/.exec(q)?.[1];
      const parent = /'([^']*)' in parents/.exec(q)?.[1];
      if (q.includes("mimeType != ")) {
        // 直下のファイルの一覧（ごみ箱に移したものは除く）
        const files = [...parents]
          .filter(([id, ps]) => ps.includes(parent ?? "") && !trashed.has(id))
          .map(([id]) => ({
            id,
            name: fileNames.get(id),
            createdTime: "2026-11-01T00:00:00.000Z",
          }));
        return json({ files });
      }
      if (name === undefined) {
        // 直下のフォルダの一覧（ごみ箱に移したものは除く）
        const files = [...folders]
          .filter(([path, id]) => path.startsWith(`${parent}/`) && !trashed.has(id))
          .map(([path, id]) => ({ id, name: path.slice(`${parent}/`.length) }));
        return json({ files });
      }
      const id = folders.get(`${parent}/${name}`);
      return json({ files: id && !trashed.has(id) ? [{ id }] : [] });
    }
    if (method === "POST" && url.pathname === "/drive/v3/files") {
      const meta = JSON.parse(body) as { name: string; parents: string[] };
      const id = `folder-${++seq}`;
      folders.set(`${meta.parents[0]}/${meta.name}`, id);
      folderMeta.set(id, { name: meta.name, parent: meta.parents[0] ?? null });
      return json({ id });
    }
    if (method === "POST" && url.pathname === "/upload/drive/v3/files") {
      const meta = JSON.parse(/\{.*\}/.exec(body)![0]) as { parents: string[]; name: string };
      const id = `file-${++seq}`;
      parents.set(id, meta.parents);
      fileNames.set(id, meta.name);
      return json({ id });
    }
    if (method === "GET" && url.pathname.startsWith("/drive/v3/files/")) {
      const id = decodeURIComponent(url.pathname.split("/").pop() ?? "");
      const folder = folderMeta.get(id);
      if (folder) return json({ name: folder.name, parents: folder.parent ? [folder.parent] : [] });
      if (!parents.has(id)) return json({ error: "not found" }, 404);
      return json({ parents: parents.get(id), trashed: trashed.has(id) });
    }
    if (method === "DELETE") {
      const id = decodeURIComponent(url.pathname.split("/").pop()!);
      if (!parents.has(id)) return new Response(null, { status: 404 });
      parents.delete(id);
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH" && body.includes('"trashed":true')) {
      const id = decodeURIComponent(url.pathname.split("/").pop()!);
      trashed.add(id);
      return json({ id });
    }
    if (method === "PATCH" && body.includes('"trashed":false')) {
      const id = decodeURIComponent(url.pathname.split("/").pop()!);
      if (!parents.has(id)) return json({ error: "notFound" }, 404);
      trashed.delete(id);
      return json({ id });
    }
    if (method === "PATCH") {
      const id = decodeURIComponent(url.pathname.split("/").pop()!);
      parents.set(id, [url.searchParams.get("addParents")!]);
      return json({ id });
    }
    return json({ error: "unexpected" }, 500);
  };
  return { calls, parents, trashed, folderMeta, fetch: fetchImpl, tokenCount: () => tokens };
}

function drive(fake: ReturnType<typeof fakeDrive>, now = () => 0) {
  return new DriveFileStore({
    clientId: "id",
    clientSecret: "secret",
    refreshToken: "refresh",
    rootFolderId: "root",
    fetch: fake.fetch,
    now,
  });
}

describe("Google Drive", () => {
  it("フォルダを作りながら置き、同じフォルダは一度だけ調べる", async () => {
    const fake = fakeDrive();
    const store = drive(fake);
    const a = await store.put(["_staging", "discord"], "1_01.jpg", bytes, "image/jpeg");
    await store.put(["_staging", "discord"], "1_02.jpg", bytes, "image/jpeg");
    expect(fake.parents.get(a.key)).toEqual(["folder-2"]);
    const folderLookups = fake.calls.filter((c) => c.method === "GET" && c.url.includes("q="));
    expect(folderLookups).toHaveLength(2);
    const upload = fake.calls.find((c) => c.url.includes("uploadType=multipart"));
    expect(upload?.body).toContain('"name":"1_01.jpg"');
    expect(upload?.body).toContain("image-bytes");
  });

  it("移すときは、元のフォルダから外して新しいフォルダに入れ、名前を変える", async () => {
    const fake = fakeDrive();
    const store = drive(fake);
    const { key } = await store.put(["_staging", "discord"], "1_01.jpg", bytes, "image/jpeg");
    const moved = await store.move(key, ["message", "m", "2026-10"], "x_01.jpg");
    expect(moved.key).toBe(key);
    const patch = fake.calls.find((c) => c.method === "PATCH")!;
    const params = new URL(patch.url).searchParams;
    expect(params.get("removeParents")).toBe("folder-2");
    expect(JSON.parse(patch.body)).toEqual({ name: "x_01.jpg" });
    expect(fake.parents.get(key)).toEqual([params.get("addParents")]);
  });

  it("接続のトークンは期限まで使い回し、切れたら取り直す", async () => {
    const fake = fakeDrive();
    let now = 0;
    const store = drive(fake, () => now);
    await store.put([], "a.jpg", bytes, "image/jpeg");
    await store.put([], "b.jpg", bytes, "image/jpeg");
    expect(fake.tokenCount()).toBe(1);
    now = 3600 * 1000;
    await store.put([], "c.jpg", bytes, "image/jpeg");
    expect(fake.tokenCount()).toBe(2);
  });

  it("直下のフォルダを一覧し、ごみ箱に移したフォルダは作り直して使う", async () => {
    const fake = fakeDrive();
    const store = drive(fake);
    await store.put(["_backup", "db", "2026-10-01"], "a.gz", bytes, "application/gzip");
    await store.put(["_backup", "db", "2026-10-02"], "a.gz", bytes, "application/gzip");
    const list = await store.listFolders(["_backup", "db"]);
    expect(list.map((f) => f.name).sort()).toEqual(["2026-10-01", "2026-10-02"]);

    const old = list.find((f) => f.name === "2026-10-01")!;
    await store.trashFolder(old.key);
    expect(fake.trashed.has(old.key)).toBe(true);
    expect((await store.listFolders(["_backup", "db"])).map((f) => f.name)).toEqual(["2026-10-02"]);
    const again = await store.put(
      ["_backup", "db", "2026-10-01"],
      "b.gz",
      bytes,
      "application/gzip",
    );
    expect(fake.parents.get(again.key)).not.toEqual([old.key]);
  });

  it("ファイルを削除でき、既に無いファイルの削除は失敗にしない", async () => {
    const fake = fakeDrive();
    const store = drive(fake);
    const { key } = await store.put(["_staging"], "a.jpg", bytes, "image/jpeg");
    await store.remove(key);
    expect(fake.parents.has(key)).toBe(false);
    await store.remove(key);
    expect(fake.calls.filter((c) => c.method === "DELETE")).toHaveLength(2);
  });

  it("ファイルの場所を最上位のフォルダからたどり、外にあるもの・無いもの・ごみ箱のものは null", async () => {
    const fake = fakeDrive();
    const store = drive(fake);
    const { key } = await store.put(["_staging", "discord"], "a.jpg", bytes, "image/jpeg");
    expect(await store.locate(key)).toEqual(["_staging", "discord"]);
    // 別の接続（フォルダの ID を覚えていない）でも、親をたどって分かる
    const fresh = drive(fake);
    expect(await fresh.locate(key)).toEqual(["_staging", "discord"]);
    await store.move(key, ["blog", "2026-10"], "x.jpg");
    expect(await fresh.locate(key)).toEqual(["blog", "2026-10"]);
    // 最上位のフォルダの外
    fake.folderMeta.set("outside", { name: "_staging", parent: null });
    fake.parents.set("stray", ["outside"]);
    expect(await store.locate("stray")).toBeNull();
    expect(await store.locate("missing")).toBeNull();
    await store.trash(key);
    expect(fake.trashed.has(key)).toBe(true);
    expect(await store.locate(key)).toBeNull();
    // 既に無いものをごみ箱に移しても失敗にしない
    await store.trash("missing");
  });

  it("フォルダの直下のファイルを一覧し、置いた日時を返す。ごみ箱のもの・下のフォルダのものは出さない", async () => {
    const fake = fakeDrive();
    const store = drive(fake);
    const a = await store.put(["_staging", "fetch"], "a.jpg", bytes, "image/jpeg");
    const b = await store.put(["_staging", "fetch"], "b.jpg", bytes, "image/jpeg");
    await store.put(["_staging", "fetch", "sub"], "c.jpg", bytes, "image/jpeg");
    await store.trash(b.key);
    expect(await store.listFiles(["_staging", "fetch"])).toEqual([
      { key: a.key, name: "a.jpg", createdAt: "2026-11-01T00:00:00.000Z" },
    ]);
  });

  it("ごみ箱から戻せる。ごみ箱の期限を過ぎて消えたものは false（決定記録 0089）", async () => {
    const fake = fakeDrive();
    const store = drive(fake);
    const { key } = await store.put(["_staging", "discord"], "1_01.jpg", bytes, "image/jpeg");
    await store.trash(key);
    expect(await store.locate(key)).toBeNull();
    expect(await store.untrash(key)).toBe(true);
    expect(fake.trashed.has(key)).toBe(false);
    expect(await store.untrash("gone")).toBe(false);
  });

  it("検索式に入る名前の ' と \\ を逃がす", async () => {
    const fake = fakeDrive();
    const store = drive(fake);
    await store.put(["it's"], "a.jpg", bytes, "image/jpeg");
    const lookup = fake.calls.find((c) => c.url.includes("q="))!;
    expect(new URL(lookup.url).searchParams.get("q")).toContain("name = 'it\\'s'");
  });
});

describe("ファイルの一部だけを読む（動画の再生。設計書 決定記録 0097）", () => {
  const read = async (range: Awaited<ReturnType<NonNullable<FileStore["openRange"]>>>) =>
    range
      ? {
          text: await new Response(range.body).text(),
          at: [range.start, range.end, range.size],
        }
      : null;

  it("手元のフォルダ・メモリは、終わりを含む範囲を返し、大きさを超えた始まりは null", async () => {
    const root = await mkdtemp(join(tmpdir(), "aletheia-storage-"));
    try {
      for (const store of [new LocalFileStore(root), new MemoryFileStore()] as FileStore[]) {
        const { key } = await store.put(["a"], "v.mp4", bytes, "video/mp4");
        expect(await read(await store.openRange!(key, 6, 7))).toEqual({
          text: "by",
          at: [6, 7, 11],
        });
        expect(await read(await store.openRange!(key, 6))).toEqual({
          text: "bytes",
          at: [6, 10, 11],
        });
        expect((await read(await store.openRange!(key, 6, 999)))?.at).toEqual([6, 10, 11]);
        expect(await store.openRange!(key, 11)).toBeNull();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("Drive は、範囲を指定して読む。範囲で返ってこなければ失敗にする", async () => {
    const ranges: (string | null)[] = [];
    let answer = () =>
      new Response("by", { status: 206, headers: { "content-range": "bytes 6-7/11" } });
    const store = new DriveFileStore({
      clientId: "id",
      clientSecret: "secret",
      refreshToken: "refresh",
      rootFolderId: "root",
      now: () => 0,
      fetch: (input, init) => {
        const url = input instanceof Request ? input.url : input.toString();
        if (url.includes("oauth2")) {
          return Promise.resolve(Response.json({ access_token: "t", expires_in: 3600 }));
        }
        ranges.push(new Headers(init?.headers).get("range"));
        return Promise.resolve(answer());
      },
    });
    expect(await read(await store.openRange("f", 6, 7))).toEqual({ text: "by", at: [6, 7, 11] });
    answer = () => new Response(null, { status: 416 });
    expect(await store.openRange("f", 11)).toBeNull();
    expect(ranges).toEqual(["bytes=6-7", "bytes=11-"]);
    answer = () => new Response("image-bytes", { status: 200 });
    await expect(store.openRange("f", 6)).rejects.toThrow("一部を読めません");
  });
});
