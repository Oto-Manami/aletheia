// 大きいファイルを読みながら置く（設計書 決定記録 0091）

import type { FileStore, FolderPath, StoredFile } from "./types.ts";

/**
 * chunks を、size バイトの 1 つのファイルとして置く。保存先が putStream を持てば読みながら送り、
 * 持たなければ丸ごと読んで put する（手元・試験用の保存先）
 */
export async function putFromStream(
  store: FileStore,
  folder: FolderPath,
  name: string,
  chunks: AsyncIterable<Uint8Array>,
  size: number,
  contentType: string,
): Promise<StoredFile> {
  if (store.putStream) return store.putStream(folder, name, chunks, size, contentType);
  const bytes = new Uint8Array(size);
  let offset = 0;
  for await (const chunk of chunks) {
    if (offset + chunk.byteLength > size)
      throw new Error("ファイルが、伝えられた大きさより大きいです");
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  if (offset !== size) throw new Error("ファイルが、伝えられた大きさより小さいです");
  return store.put(folder, name, bytes, contentType);
}

/**
 * 読んだ断片を、決まった大きさ（最後だけ短くてよい）の断片にまとめ直す。合計が size と違えば失敗する
 */
export async function* rechunk(
  chunks: AsyncIterable<Uint8Array>,
  chunkSize: number,
  size: number,
): AsyncGenerator<Uint8Array> {
  let buffer = new Uint8Array(chunkSize);
  let filled = 0;
  let total = 0;
  for await (const chunk of chunks) {
    total += chunk.byteLength;
    if (total > size) throw new Error("ファイルが、伝えられた大きさより大きいです");
    let at = 0;
    while (at < chunk.byteLength) {
      const n = Math.min(chunkSize - filled, chunk.byteLength - at);
      buffer.set(chunk.subarray(at, at + n), filled);
      filled += n;
      at += n;
      if (filled === chunkSize) {
        yield buffer;
        buffer = new Uint8Array(chunkSize);
        filled = 0;
      }
    }
  }
  if (total !== size) throw new Error("ファイルが、伝えられた大きさより小さいです");
  if (filled > 0) yield buffer.subarray(0, filled);
}
