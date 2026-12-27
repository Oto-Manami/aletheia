import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { Readable } from "node:stream";
import type { FileRange, FileStore, FolderPath, StoredFile } from "./types.ts";

/** この機械のディスクにあるファイルの一部を読む（start がファイルの大きさ以上なら null） */
export async function openFileRange(
  path: string,
  start: number,
  end?: number,
): Promise<FileRange | null> {
  const { size } = await stat(path);
  if (start >= size) return null;
  const last = Math.min(end ?? size - 1, size - 1);
  const stream = createReadStream(path, { start, end: last });
  return {
    body: Readable.toWeb(stream) as ReadableStream<Uint8Array>,
    start,
    end: last,
    size,
  };
}

/** 手元のフォルダを保存先にする（開発用）。storage_key は保存先のフォルダからの相対パス */
export class LocalFileStore implements FileStore {
  readonly provider = "local";
  constructor(private readonly root: string) {}

  private pathOf(key: string): string {
    const full = resolve(this.root, key);
    if (relative(resolve(this.root), full).startsWith("..")) {
      throw new Error(`保存先の外を指しています: ${key}`);
    }
    return full;
  }

  // 手元では種類を記録しない（拡張子で分かる）
  async put(folder: FolderPath, name: string, bytes: Uint8Array): Promise<StoredFile> {
    const key = join(...folder, name)
      .split(sep)
      .join("/");
    const full = this.pathOf(key);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes, { flag: "wx" });
    return { key };
  }

  /** 大きいファイルを、読みながら書く（設計書 決定記録 0091） */
  async putStream(
    folder: FolderPath,
    name: string,
    chunks: AsyncIterable<Uint8Array>,
    size: number,
  ): Promise<StoredFile> {
    const key = join(...folder, name)
      .split(sep)
      .join("/");
    const full = this.pathOf(key);
    await mkdir(dirname(full), { recursive: true });
    const out = await open(full, "wx");
    let total = 0;
    try {
      for await (const chunk of chunks) {
        total += chunk.byteLength;
        if (total > size) throw new Error("ファイルが、伝えられた大きさより大きいです");
        await out.write(chunk);
      }
      if (total !== size) throw new Error("ファイルが、伝えられた大きさより小さいです");
      await out.close();
    } catch (e) {
      await out.close().catch(() => undefined);
      await rm(full, { force: true });
      throw e;
    }
    return { key };
  }

  /** 手元では場所がそのまま ID なので、移すと ID が変わる */
  async move(key: string, folder: FolderPath, name: string): Promise<StoredFile> {
    const next = join(...folder, name)
      .split(sep)
      .join("/");
    const target = this.pathOf(next);
    await mkdir(dirname(target), { recursive: true });
    await rename(this.pathOf(key), target);
    return { key: next };
  }

  async get(key: string): Promise<Uint8Array> {
    return new Uint8Array(await readFile(this.pathOf(key)));
  }

  openRange(key: string, start: number, end?: number): Promise<FileRange | null> {
    return openFileRange(this.pathOf(key), start, end);
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }

  /** 手元では、保存先の中の .trash へ移す */
  async trash(key: string): Promise<void> {
    const full = this.pathOf(key);
    if (!existsSync(full)) return;
    const target = this.pathOf(join(".trash", key));
    await mkdir(dirname(target), { recursive: true });
    await rename(full, target);
  }

  /** 手元の .trash から元の場所に戻す */
  async untrash(key: string): Promise<boolean> {
    const source = this.pathOf(join(".trash", key));
    if (!existsSync(source)) return false;
    const full = this.pathOf(key);
    await mkdir(dirname(full), { recursive: true });
    await rename(source, full);
    return true;
  }

  locate(key: string): Promise<FolderPath | null> {
    let full: string;
    try {
      full = this.pathOf(key);
    } catch {
      return Promise.resolve(null);
    }
    if (!existsSync(full)) return Promise.resolve(null);
    return Promise.resolve(key.split("/").slice(0, -1));
  }
}
