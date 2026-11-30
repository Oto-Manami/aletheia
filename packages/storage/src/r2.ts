// Cloudflare R2 を保存先にする（設計書 決定記録 0086）
//
// R2 の S3 互換 API を直接呼ぶ。ライブラリは使わず、署名（AWS Signature Version 4）を node:crypto で作る。
// - 鍵はバケット 1 つだけに絞ったものを使う前提。バケットの作成・一覧は行わない
// - storage_key はバケットの中の場所（`<フォルダ>/<名前>`）。移すと変わる
// - フォルダは場所の前置き（`a/b/`）で表す。R2 にごみ箱は無いので、ごみ箱に移す操作は削除にする

import { createHash, createHmac } from "node:crypto";
import type {
  FileEntry,
  FileStore,
  FolderEntry,
  FolderPath,
  FolderStore,
  StoredFile,
} from "./types.ts";

export interface R2Options {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  /** 既定は https://<accountId>.r2.cloudflarestorage.com（テストで差し替える） */
  endpoint?: string;
  fetch?: typeof fetch;
  now?: () => Date;
}

export class R2Error extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "R2Error";
  }
}

const REGION = "auto";
const SERVICE = "s3";
const UNSIGNED = "UNSIGNED-PAYLOAD";
/** 期限つきの URL に付けられる最長（7 日） */
const MAX_EXPIRES = 7 * 24 * 3600;

/** RFC 3986 の予約されていない文字以外を %XX にする（S3 の署名の決まり） */
function encode(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** 場所を URL のパスにする（区切りの / は残す） */
function encodePath(path: string): string {
  return path.split("/").map(encode).join("/");
}

const sha256 = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) =>
  createHmac("sha256", key).update(data).digest();

/** 'YYYYMMDDTHHMMSSZ' */
function amzDate(now: Date): string {
  return now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
}

export interface SignInput {
  method: string;
  host: string;
  /** 符号化した後のパス（/ から始まる） */
  path: string;
  query?: [string, string][];
  /** 署名に含めるヘッダー（名前は小文字）。host は自動で足す */
  headers?: Record<string, string>;
  payloadHash: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  service: string;
  now: Date;
}

function canonicalQuery(query: [string, string][]): string {
  return query
    .map(([k, v]) => [encode(k), encode(v)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join("&");
}

function signature(input: SignInput, query: [string, string][], headers: Record<string, string>) {
  const date = amzDate(input.now);
  const day = date.slice(0, 8);
  const scope = `${day}/${input.region}/${input.service}/aws4_request`;
  const names = Object.keys(headers).sort();
  const canonical = [
    input.method,
    input.path,
    canonicalQuery(query),
    names.map((n) => `${n}:${headers[n]!.trim()}\n`).join(""),
    names.join(";"),
    input.payloadHash,
  ].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", date, scope, sha256(canonical)].join("\n");
  let key: Buffer = hmac(`AWS4${input.secretAccessKey}`, day);
  key = hmac(key, input.region);
  key = hmac(key, input.service);
  key = hmac(key, "aws4_request");
  return {
    signature: createHmac("sha256", key).update(toSign).digest("hex"),
    scope,
    date,
    signedHeaders: names.join(";"),
  };
}

/** ヘッダーで署名する。送るべきヘッダー（authorization を含む。host は除く）を返す */
export function signHeaders(input: SignInput): Record<string, string> {
  const headers: Record<string, string> = {
    ...input.headers,
    host: input.host,
    "x-amz-date": amzDate(input.now),
    "x-amz-content-sha256": input.payloadHash,
  };
  const s = signature(input, input.query ?? [], headers);
  const rest: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) if (name !== "host") rest[name] = value;
  return {
    ...rest,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.accessKeyId}/${s.scope}, SignedHeaders=${s.signedHeaders}, Signature=${s.signature}`,
  };
}

/** 期限つきの URL を作る（署名をクエリに入れる。中身のハッシュは UNSIGNED-PAYLOAD） */
export function presignUrl(input: Omit<SignInput, "payloadHash">, expiresSeconds: number): string {
  const date = amzDate(input.now);
  const scope = `${date.slice(0, 8)}/${input.region}/${input.service}/aws4_request`;
  const query: [string, string][] = [
    ...(input.query ?? []),
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${input.accessKeyId}/${scope}`],
    ["X-Amz-Date", date],
    ["X-Amz-Expires", String(expiresSeconds)],
    ["X-Amz-SignedHeaders", "host"],
  ];
  const s = signature({ ...input, payloadHash: UNSIGNED }, query, { host: input.host });
  return `https://${input.host}${input.path}?${canonicalQuery(query)}&X-Amz-Signature=${s.signature}`;
}

/** XML の中の文字を戻す */
function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function tags(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]!);
}

export class R2FileStore implements FileStore, FolderStore {
  readonly provider = "r2";
  private readonly fetch: typeof fetch;
  private readonly now: () => Date;
  private readonly endpoint: URL;

  constructor(private readonly options: R2Options) {
    this.fetch = options.fetch ?? fetch;
    this.now = options.now ?? (() => new Date());
    this.endpoint = new URL(
      options.endpoint ?? `https://${options.accountId}.r2.cloudflarestorage.com`,
    );
  }

  /** フォルダの並びと名前から場所を作る。空・. ・.. の部分は使えない */
  private static place(folder: FolderPath, name?: string): string {
    const parts = name === undefined ? [...folder] : [...folder, name];
    for (const p of parts) {
      if (p === "" || p === "." || p === ".." || p.includes("/")) {
        throw new Error(`使えない名前です: ${JSON.stringify(p)}`);
      }
    }
    return parts.join("/");
  }

  private path(key = ""): string {
    return `/${encode(this.options.bucket)}${key ? `/${encodePath(key)}` : ""}`;
  }

  private async request(
    method: string,
    key: string,
    opts: {
      query?: [string, string][];
      headers?: Record<string, string>;
      body?: Uint8Array;
      ok?: number[];
    } = {},
  ): Promise<Response> {
    const path = this.path(key);
    const query = opts.query ?? [];
    const headers = signHeaders({
      method,
      host: this.endpoint.host,
      path,
      query,
      headers: opts.headers ?? {},
      payloadHash: opts.body ? sha256(opts.body) : sha256(""),
      accessKeyId: this.options.accessKeyId,
      secretAccessKey: this.options.secretAccessKey,
      region: REGION,
      service: SERVICE,
      now: this.now(),
    });
    const url = `${this.endpoint.origin}${path}${query.length > 0 ? `?${canonicalQuery(query)}` : ""}`;
    const res = await this.fetch(url, {
      method,
      headers,
      ...(opts.body ? { body: opts.body } : {}),
    });
    if (!res.ok && !(opts.ok ?? []).includes(res.status)) {
      const text = await res.text().catch(() => "");
      const code = tags(text, "Code")[0] ?? String(res.status);
      throw new R2Error(res.status, `R2 の操作に失敗しました（${method} ${code}）`);
    }
    return res;
  }

  async put(
    folder: FolderPath,
    name: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<StoredFile> {
    const key = R2FileStore.place(folder, name);
    await this.request("PUT", key, { headers: { "content-type": contentType }, body: bytes });
    return { key };
  }

  /** 写してから元を消す（R2 に名前を変える操作は無い）。移した後の場所を返す */
  async move(key: string, folder: FolderPath, name: string): Promise<StoredFile> {
    const next = R2FileStore.place(folder, name);
    if (next === key) return { key };
    await this.request("PUT", next, {
      headers: { "x-amz-copy-source": `/${encode(this.options.bucket)}/${encodePath(key)}` },
    });
    await this.remove(key);
    return { key: next };
  }

  async get(key: string): Promise<Uint8Array> {
    const res = await this.request("GET", key);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** 無いファイルを消しても失敗にしない（S3 の DELETE は無くても 204） */
  async remove(key: string): Promise<void> {
    const res = await this.request("DELETE", key, { ok: [404] });
    await res.body?.cancel();
  }

  /** R2 にごみ箱は無いので、削除する */
  trash(key: string): Promise<void> {
    return this.remove(key);
  }

  async locate(key: string): Promise<FolderPath | null> {
    const res = await this.request("HEAD", key, { ok: [404] });
    await res.body?.cancel();
    if (res.status === 404) return null;
    return key.split("/").slice(0, -1);
  }

  /**
   * 期限つきの URL（読むだけ）。期限は 1 秒〜7 日。at を渡すと、その時刻に署名したことにする
   * （同じ時刻なら同じ URL になり、ブラウザが覚えたものを使い回せる）
   */
  presignGet(key: string, expiresSeconds: number, at: Date = this.now()): string {
    const expires = Math.min(Math.max(Math.floor(expiresSeconds), 1), MAX_EXPIRES);
    return presignUrl(
      {
        method: "GET",
        host: this.endpoint.host,
        path: this.path(key),
        accessKeyId: this.options.accessKeyId,
        secretAccessKey: this.options.secretAccessKey,
        region: REGION,
        service: SERVICE,
        now: at,
      },
      expires,
    );
  }

  /** 前置きの下を一覧する（delimiter を付けると直下だけ） */
  private async list(prefix: string, delimiter: boolean) {
    const files: { key: string; lastModified: string | null }[] = [];
    const folders: string[] = [];
    let token: string | undefined;
    do {
      const query: [string, string][] = [
        ["list-type", "2"],
        ["prefix", prefix],
      ];
      if (delimiter) query.push(["delimiter", "/"]);
      if (token) query.push(["continuation-token", token]);
      const xml = await (await this.request("GET", "", { query })).text();
      for (const c of tags(xml, "Contents")) {
        const key = tags(c, "Key")[0];
        if (key !== undefined) {
          files.push({
            key: unescapeXml(key),
            lastModified: tags(c, "LastModified")[0] ?? null,
          });
        }
      }
      for (const c of tags(xml, "CommonPrefixes")) {
        const p = tags(c, "Prefix")[0];
        if (p !== undefined) folders.push(unescapeXml(p));
      }
      const truncated = tags(xml, "IsTruncated")[0] === "true";
      token = truncated ? tags(xml, "NextContinuationToken")[0] : undefined;
      if (token) token = unescapeXml(token);
    } while (token);
    return { files, folders };
  }

  private static prefixOf(folder: FolderPath): string {
    return folder.length === 0 ? "" : `${R2FileStore.place(folder)}/`;
  }

  /** 直下のフォルダ。key はフォルダの場所（末尾の / を除く） */
  async listFolders(folder: FolderPath): Promise<FolderEntry[]> {
    const prefix = R2FileStore.prefixOf(folder);
    const { folders } = await this.list(prefix, true);
    return folders.map((p) => {
      const key = p.replace(/\/$/, "");
      return { name: key.slice(prefix.length), key };
    });
  }

  async listFiles(folder: FolderPath): Promise<FileEntry[]> {
    const prefix = R2FileStore.prefixOf(folder);
    const { files } = await this.list(prefix, true);
    return files.map((f) => ({
      key: f.key,
      name: f.key.slice(prefix.length),
      createdAt: f.lastModified ? new Date(f.lastModified).toISOString() : null,
    }));
  }

  /** フォルダの下をすべて削除する（R2 にごみ箱は無い） */
  async trashFolder(key: string): Promise<void> {
    if (!key) throw new Error("最上位は消せません");
    const { files } = await this.list(`${key.replace(/\/$/, "")}/`, false);
    for (const f of files) await this.remove(f.key);
  }
}
