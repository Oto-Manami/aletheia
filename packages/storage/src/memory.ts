import { randomUUID } from "node:crypto";
import type {
  FileEntry,
  FileRange,
  FileStore,
  FolderEntry,
  FolderPath,
  FolderStore,
  StoredFile,
} from "./types.ts";

/** テスト用の保存先。中身と場所をメモリに持つ */
export class MemoryFileStore implements FileStore, FolderStore {
  readonly provider = "memory";
  readonly files = new Map<
    string,
    { path: string; bytes: Uint8Array; contentType: string; createdAt: string }
  >();
  /** 置いた日時を決める（テストで日時を変えるため） */
  now: () => Date = () => new Date();

  put(
    folder: FolderPath,
    name: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<StoredFile> {
    const key = randomUUID();
    this.files.set(key, {
      path: [...folder, name].join("/"),
      bytes,
      contentType,
      createdAt: this.now().toISOString(),
    });
    return Promise.resolve({ key });
  }

  move(key: string, folder: FolderPath, name: string): Promise<StoredFile> {
    const file = this.files.get(key);
    if (!file) return Promise.reject(new Error(`ファイルがありません: ${key}`));
    file.path = [...folder, name].join("/");
    return Promise.resolve({ key });
  }

  get(key: string): Promise<Uint8Array> {
    const file = this.files.get(key);
    return file
      ? Promise.resolve(file.bytes)
      : Promise.reject(new Error(`ファイルがありません: ${key}`));
  }

  async openRange(key: string, start: number, end?: number): Promise<FileRange | null> {
    const bytes = await this.get(key);
    const size = bytes.byteLength;
    if (start >= size) return null;
    const last = Math.min(end ?? size - 1, size - 1);
    const part = bytes.slice(start, last + 1);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(part);
        controller.close();
      },
    });
    return { body, start, end: last, size };
  }

  /** 場所からファイルを探す（テストの確認用） */
  pathOf(key: string): string | undefined {
    return this.files.get(key)?.path;
  }

  /** フォルダは、ファイルの場所から分かるものだけ。ID は場所そのもの */
  listFolders(folder: FolderPath): Promise<FolderEntry[]> {
    const prefix = folder.length > 0 ? `${folder.join("/")}/` : "";
    const names = new Set<string>();
    for (const file of this.files.values()) {
      if (!file.path.startsWith(prefix)) continue;
      const rest = file.path.slice(prefix.length).split("/");
      if (rest.length > 1) names.add(rest[0]!);
    }
    return Promise.resolve([...names].sort().map((name) => ({ name, key: `${prefix}${name}` })));
  }

  listFiles(folder: FolderPath): Promise<FileEntry[]> {
    const dir = folder.join("/");
    const entries: FileEntry[] = [];
    for (const [key, file] of this.files) {
      const at = file.path.lastIndexOf("/");
      if ((at < 0 ? "" : file.path.slice(0, at)) !== dir) continue;
      entries.push({ key, name: file.path.slice(at + 1), createdAt: file.createdAt });
    }
    return Promise.resolve(entries.sort((a, b) => a.name.localeCompare(b.name)));
  }

  trashFolder(key: string): Promise<void> {
    for (const [id, file] of this.files) {
      if (file.path.startsWith(`${key}/`)) this.files.delete(id);
    }
    return Promise.resolve();
  }

  remove(key: string): Promise<void> {
    this.files.delete(key);
    return Promise.resolve();
  }

  /** ごみ箱に移したファイル（テストの確認用） */
  readonly trashed = new Set<string>();

  /** ごみ箱の中身（戻すため） */
  private readonly bin = new Map<
    string,
    { path: string; bytes: Uint8Array; contentType: string; createdAt: string }
  >();

  trash(key: string): Promise<void> {
    const file = this.files.get(key);
    if (file && this.files.delete(key)) {
      this.trashed.add(key);
      this.bin.set(key, file);
    }
    return Promise.resolve();
  }

  untrash(key: string): Promise<boolean> {
    const file = this.bin.get(key);
    if (!file) return Promise.resolve(false);
    this.bin.delete(key);
    this.trashed.delete(key);
    this.files.set(key, file);
    return Promise.resolve(true);
  }

  /** ごみ箱を空にする（ごみ箱の期限を過ぎた場面のテスト用） */
  emptyTrash(): void {
    this.bin.clear();
  }

  locate(key: string): Promise<FolderPath | null> {
    const file = this.files.get(key);
    return Promise.resolve(file ? file.path.split("/").slice(0, -1) : null);
  }
}
