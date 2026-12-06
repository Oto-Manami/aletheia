// 大きいファイルを受け取りながら仮置きの場所に置く（設計書 決定記録 0091）。データベースは使わない
import { createHash } from "node:crypto";
import { MemoryFileStore } from "@aletheia/storage";
import { describe, expect, it } from "vitest";
import { MAX_PREVIEW_BYTES, readStagedFile, stageFileStream } from "../src/files.ts";

const video = Uint8Array.from({ length: 300_000 }, (_, i) => i % 253);
const videoSha = createHash("sha256").update(video).digest("hex");

async function* pieces(bytes: Uint8Array, size = 65_536) {
  for (let at = 0; at < bytes.byteLength; at += size)
    yield await Promise.resolve(bytes.subarray(at, at + size));
}

const input = (size = video.byteLength) => ({
  route: "discord",
  routeRef: "1",
  index: 1,
  name: "見本の番組 #1.mp4",
  contentType: "video/mp4",
  size,
  chunks: pieces(video),
});

describe("stageFileStream", () => {
  it("受け取りながら SHA-256 を計算し、仮置きの場所に置く", async () => {
    const files = new MemoryFileStore();
    const staged = await stageFileStream(files, input());
    expect(staged).toEqual(
      expect.objectContaining({
        provider: files.provider,
        sha256: videoSha,
        size: video.byteLength,
        name: "見本の番組 #1.mp4",
        content_type: "video/mp4",
      }),
    );
    expect(await files.locate(staged.storage_key)).toEqual(["_staging", "discord"]);
    expect(Buffer.from(await files.get(staged.storage_key)).equals(Buffer.from(video))).toBe(true);
  });

  it("伝えられた大きさと合わなければ失敗する", async () => {
    const files = new MemoryFileStore();
    await expect(stageFileStream(files, input(video.byteLength + 1))).rejects.toThrow();
    await expect(stageFileStream(files, input(video.byteLength - 1))).rejects.toThrow();
  });
});

describe("readStagedFile", () => {
  it("承認の画面で丸ごと読むのは、上限までの大きさのファイルだけ", async () => {
    const files = new MemoryFileStore();
    const staged = await stageFileStream(files, input());
    expect((await readStagedFile(files, [staged], videoSha))?.bytes.byteLength).toBe(
      video.byteLength,
    );
    const huge = { ...staged, size: MAX_PREVIEW_BYTES + 1 };
    expect(await readStagedFile(files, [huge], videoSha)).toBeNull();
  });
});
