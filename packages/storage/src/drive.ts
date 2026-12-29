// Google Drive を保存先にする
//
// 専用アカウントの OAuth（更新用トークン）で接続する（決定記録 0001。サービスアカウントは
// 個人のドライブに保存容量を持たないため使わない）。Google のライブラリは使わず、Drive の REST API を直接呼ぶ。

import { rechunk } from "./stream.ts";
import type {
  FileEntry,
  FileRange,
  FileStore,
  FolderEntry,
  FolderPath,
  FolderStore,
  StoredFile,
} from "./types.ts";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";
const FOLDER = "application/vnd.google-apps.folder";
/** 再開可能なアップロードで 1 回に送る大きさ（256 KiB の倍数。設計書 決定記録 0091） */
const UPLOAD_CHUNK = 16 * 1024 * 1024;
/** 1 つの断片を送り直す回数 */
const CHUNK_ATTEMPTS = 5;

export interface DriveOptions {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** アーカイブの最上位のフォルダの ID。この下だけを扱う */
  rootFolderId: string;
  fetch?: typeof fetch;
  now?: () => number;
  /** 大きいファイルを 1 回に送る大きさ（256 KiB の倍数。既定 16 MiB。試験で小さくする） */
  uploadChunkBytes?: number;
}

export class DriveError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "DriveError";
  }
}

/** Drive の検索式の中の文字列を書く */
function quote(value: string): string {
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

export class DriveFileStore implements FileStore, FolderStore {
  readonly provider = "gdrive";
  private readonly fetch: typeof fetch;
  private readonly now: () => number;
  private token: { value: string; expiresAt: number } | null = null;
  /** フォルダの並び → フォルダの ID */
  private readonly folders = new Map<string, Promise<string>>();
  /** フォルダの ID → 名前と親（ファイルの場所をたどるときに使う。フォルダは名前も親も変えない） */
  private readonly folderInfo = new Map<string, { name: string; parent: string | null }>();

  constructor(private readonly options: DriveOptions) {
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt - 60_000 > this.now()) return this.token.value;
    const res = await this.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        refresh_token: this.options.refreshToken,
        grant_type: "refresh_token",
      }),
    });
    const json = (await res.json()) as {
      access_token?: string;
      expires_in?: number;
      error?: string;
    };
    if (!res.ok || !json.access_token) {
      throw new DriveError(res.status, `Drive に接続できません（${json.error ?? res.status}）`);
    }
    this.token = {
      value: json.access_token,
      expiresAt: this.now() + (json.expires_in ?? 3600) * 1000,
    };
    return json.access_token;
  }

  private async call<T>(url: string, init: RequestInit = {}): Promise<T> {
    const res = await this.fetch(url, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        authorization: `Bearer ${await this.accessToken()}`,
      },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new DriveError(
        res.status,
        `Drive の操作に失敗しました（${res.status}）${text.slice(0, 200)}`,
      );
    }
    return (await res.json()) as T;
  }

  /** フォルダの並びをたどり、無ければ作る。同じ並びは一度だけ調べる */
  private folderId(folder: FolderPath): Promise<string> {
    if (folder.length === 0) return Promise.resolve(this.options.rootFolderId);
    const cacheKey = folder.join("/");
    const cached = this.folders.get(cacheKey);
    if (cached) return cached;
    const pending = (async () => {
      const parent = await this.folderId(folder.slice(0, -1));
      const name = folder[folder.length - 1]!;
      const q = `name = ${quote(name)} and ${quote(parent)} in parents and mimeType = '${FOLDER}' and trashed = false`;
      const found = await this.call<{ files: { id: string }[] }>(
        `${API}/files?${new URLSearchParams({ q, fields: "files(id)", pageSize: "1" }).toString()}`,
      );
      const existing = found.files[0]?.id;
      if (existing) {
        this.folderInfo.set(existing, { name, parent });
        return existing;
      }
      const created = await this.call<{ id: string }>(`${API}/files?fields=id`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }),
      });
      this.folderInfo.set(created.id, { name, parent });
      return created.id;
    })();
    // 失敗したら次に調べ直せるようにする
    pending.catch(() => this.folders.delete(cacheKey));
    this.folders.set(cacheKey, pending);
    return pending;
  }

  async put(
    folder: FolderPath,
    name: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<StoredFile> {
    const parent = await this.folderId(folder);
    const boundary = `aletheia-${this.now()}-${Math.random().toString(36).slice(2)}`;
    const metadata = JSON.stringify({ name, parents: [parent] });
    const head = `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\ncontent-type: ${contentType}\r\n\r\n`;
    const tail = `\r\n--${boundary}--`;
    const body = new Blob([head, bytes, tail]);
    const created = await this.call<{ id: string }>(`${UPLOAD}?uploadType=multipart&fields=id`, {
      method: "POST",
      headers: { "content-type": `multipart/related; boundary=${boundary}` },
      body,
    });
    return { key: created.id };
  }

  /**
   * 大きいファイルを、再開可能なアップロードで 16 MiB ずつ送る（メモリに丸ごと載せない。設計書 決定記録 0091）。
   * 断片が届かなかったときは、Drive が受け取った所を確かめて、続きから送り直す
   */
  async putStream(
    folder: FolderPath,
    name: string,
    chunks: AsyncIterable<Uint8Array>,
    size: number,
    contentType: string,
  ): Promise<StoredFile> {
    const parent = await this.folderId(folder);
    const start = await this.fetch(`${UPLOAD}?uploadType=resumable&fields=id`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        "content-type": "application/json; charset=UTF-8",
        "x-upload-content-type": contentType,
        "x-upload-content-length": String(size),
      },
      body: JSON.stringify({ name, parents: [parent] }),
    });
    const session = start.headers.get("location");
    if (!start.ok || !session) {
      const text = await start.text().catch(() => "");
      throw new DriveError(
        start.status,
        `Drive へのアップロードを始められません（${start.status}）${text.slice(0, 200)}`,
      );
    }
    let offset = 0;
    const chunkSize = this.options.uploadChunkBytes ?? UPLOAD_CHUNK;
    for await (const chunk of rechunk(chunks, chunkSize, size)) {
      const done = await this.sendChunk(session, chunk, offset, size);
      offset += chunk.byteLength;
      if (done) return { key: done.id };
    }
    throw new DriveError(0, "Drive へのアップロードが終わりませんでした");
  }

  /** 断片を 1 つ送る。最後の断片なら作ったファイルの ID を返す */
  private async sendChunk(
    session: string,
    chunk: Uint8Array,
    offset: number,
    size: number,
  ): Promise<{ id: string } | null> {
    let sent = 0;
    for (let attempt = 1; ; attempt++) {
      const part = chunk.subarray(sent);
      const from = offset + sent;
      const res = await this.fetch(session, {
        method: "PUT",
        // 送りかけを表す 308 を、転送の指示として扱わせない
        redirect: "manual",
        headers: {
          authorization: `Bearer ${await this.accessToken()}`,
          "content-range": `bytes ${from}-${from + part.byteLength - 1}/${size}`,
        },
        body: part,
      }).catch(() => null);
      const outcome = await this.uploadOutcome(res, offset, chunk.byteLength);
      if (outcome.kind === "done") return outcome.file;
      if (outcome.kind === "partial") {
        if (outcome.received >= chunk.byteLength) return null;
        sent = outcome.received;
      } else if (outcome.kind === "fatal") {
        throw outcome.error;
      }
      if (attempt >= CHUNK_ATTEMPTS) {
        throw new DriveError(
          res?.status ?? 0,
          "Drive への送信を何度か試しましたが、届きませんでした",
        );
      }
      if (outcome.kind === "retry") {
        await new Promise((r) => setTimeout(r, 1000 * 2 ** (attempt - 1)));
        // どこまで届いたかを確かめて、続きから送る
        const status = await this.fetch(session, {
          method: "PUT",
          redirect: "manual",
          headers: {
            authorization: `Bearer ${await this.accessToken()}`,
            "content-range": `bytes */${size}`,
          },
        }).catch(() => null);
        const checked = await this.uploadOutcome(status, offset, chunk.byteLength);
        if (checked.kind === "done") return checked.file;
        if (checked.kind === "partial") {
          if (checked.received >= chunk.byteLength) return null;
          sent = Math.max(0, checked.received);
        }
      }
    }
  }

  /** 再開可能なアップロードの応答を読む。received は、この断片のうち届いた大きさ */
  private async uploadOutcome(
    res: Response | null,
    offset: number,
    length: number,
  ): Promise<
    | { kind: "done"; file: { id: string } }
    | { kind: "partial"; received: number }
    | { kind: "retry" }
    | { kind: "fatal"; error: DriveError }
  > {
    if (!res) return { kind: "retry" };
    if (res.status === 200 || res.status === 201) {
      return { kind: "done", file: (await res.json()) as { id: string } };
    }
    if (res.status === 308) {
      // Range: bytes=0-<最後に届いたバイト>。無ければ何も届いていない
      const end = /bytes=0-(\d+)/.exec(res.headers.get("range") ?? "")?.[1];
      const received = end === undefined ? 0 : Number(end) + 1;
      return { kind: "partial", received: Math.min(length, Math.max(0, received - offset)) };
    }
    if (res.status >= 500 || res.status === 429 || res.status === 408) return { kind: "retry" };
    const text = await res.text().catch(() => "");
    return {
      kind: "fatal",
      error: new DriveError(
        res.status,
        `Drive への送信に失敗しました（${res.status}）${text.slice(0, 200)}`,
      ),
    };
  }

  async move(key: string, folder: FolderPath, name: string): Promise<StoredFile> {
    const parent = await this.folderId(folder);
    const current = await this.call<{ parents?: string[] }>(
      `${API}/files/${encodeURIComponent(key)}?fields=parents`,
    );
    const params = new URLSearchParams({ addParents: parent, fields: "id" });
    const remove = (current.parents ?? []).filter((p) => p !== parent);
    if (remove.length > 0) params.set("removeParents", remove.join(","));
    await this.call(`${API}/files/${encodeURIComponent(key)}?${params.toString()}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
    return { key };
  }

  async get(key: string): Promise<Uint8Array> {
    const res = await this.fetch(`${API}/files/${encodeURIComponent(key)}?alt=media`, {
      headers: { authorization: `Bearer ${await this.accessToken()}` },
    });
    if (!res.ok) throw new DriveError(res.status, `Drive のファイルを読めません（${res.status}）`);
    return new Uint8Array(await res.arrayBuffer());
  }

  async openRange(key: string, start: number, end?: number): Promise<FileRange | null> {
    const res = await this.fetch(`${API}/files/${encodeURIComponent(key)}?alt=media`, {
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        range: `bytes=${start}-${end ?? ""}`,
      },
    });
    if (res.status === 416) {
      await res.body?.cancel();
      return null;
    }
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(res.headers.get("content-range") ?? "");
    if (res.status !== 206 || !range || !res.body) {
      await res.body?.cancel();
      throw new DriveError(res.status, `Drive のファイルの一部を読めません（${res.status}）`);
    }
    return {
      body: res.body,
      start: Number(range[1]),
      end: Number(range[2]),
      size: Number(range[3]),
    };
  }

  async listFolders(folder: FolderPath): Promise<FolderEntry[]> {
    const parent = await this.folderId(folder);
    const q = `${quote(parent)} in parents and mimeType = '${FOLDER}' and trashed = false`;
    const entries: FolderEntry[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q,
        fields: "nextPageToken,files(id,name)",
        pageSize: "1000",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const page = await this.call<{
        files: { id: string; name: string }[];
        nextPageToken?: string;
      }>(`${API}/files?${params.toString()}`);
      entries.push(...page.files.map((f) => ({ name: f.name, key: f.id })));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return entries;
  }

  async listFiles(folder: FolderPath): Promise<FileEntry[]> {
    const parent = await this.folderId(folder);
    const q = `${quote(parent)} in parents and mimeType != '${FOLDER}' and trashed = false`;
    const entries: FileEntry[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({
        q,
        fields: "nextPageToken,files(id,name,createdTime)",
        pageSize: "1000",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const page = await this.call<{
        files: { id: string; name: string; createdTime?: string }[];
        nextPageToken?: string;
      }>(`${API}/files?${params.toString()}`);
      entries.push(
        ...page.files.map((f) => ({ name: f.name, key: f.id, createdAt: f.createdTime ?? null })),
      );
      pageToken = page.nextPageToken;
    } while (pageToken);
    return entries;
  }

  async trashFolder(key: string): Promise<void> {
    await this.call(`${API}/files/${encodeURIComponent(key)}?fields=id`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
    // ごみ箱に移したフォルダを、次に置くときに使わないようにする
    this.folders.clear();
  }

  /** ごみ箱に移す（Drive では 30 日間戻せる）。既に無いものは何もしない */
  async trash(key: string): Promise<void> {
    const res = await this.fetch(`${API}/files/${encodeURIComponent(key)}?fields=id`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ trashed: true }),
    });
    if (!res.ok && res.status !== 404) {
      throw new DriveError(res.status, `Drive のファイルをごみ箱に移せません（${res.status}）`);
    }
  }

  /** ごみ箱から戻す（ごみ箱の期限を過ぎて消えたものは false） */
  async untrash(key: string): Promise<boolean> {
    const res = await this.fetch(`${API}/files/${encodeURIComponent(key)}?fields=id`, {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${await this.accessToken()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ trashed: false }),
    });
    if (res.status === 404) return false;
    if (!res.ok) {
      throw new DriveError(res.status, `Drive のファイルをごみ箱から戻せません（${res.status}）`);
    }
    return true;
  }

  /** 親のフォルダを最上位のフォルダまでたどる。ごみ箱にあるもの・最上位のフォルダの外にあるものは null */
  async locate(key: string): Promise<FolderPath | null> {
    const res = await this.fetch(`${API}/files/${encodeURIComponent(key)}?fields=parents,trashed`, {
      headers: { authorization: `Bearer ${await this.accessToken()}` },
    });
    if (res.status === 404) return null;
    if (!res.ok)
      throw new DriveError(res.status, `Drive のファイルを調べられません（${res.status}）`);
    const file = (await res.json()) as { parents?: string[]; trashed?: boolean };
    if (file.trashed) return null;
    const names: string[] = [];
    let current = file.parents?.[0] ?? null;
    // フォルダの深さは数段なので、念のため 20 段で打ち切る
    for (let depth = 0; current && current !== this.options.rootFolderId; depth++) {
      if (depth >= 20) return null;
      let info = this.folderInfo.get(current);
      if (!info) {
        const folder = await this.call<{ name: string; parents?: string[] }>(
          `${API}/files/${encodeURIComponent(current)}?fields=name,parents`,
        );
        info = { name: folder.name, parent: folder.parents?.[0] ?? null };
        this.folderInfo.set(current, info);
      }
      names.unshift(info.name);
      current = info.parent;
    }
    return current === this.options.rootFolderId ? names : null;
  }

  async remove(key: string): Promise<void> {
    const res = await this.fetch(`${API}/files/${encodeURIComponent(key)}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${await this.accessToken()}` },
    });
    // 既に無いものは消えたものとして扱う
    if (!res.ok && res.status !== 404) {
      throw new DriveError(res.status, `Drive のファイルを削除できません（${res.status}）`);
    }
  }
}
