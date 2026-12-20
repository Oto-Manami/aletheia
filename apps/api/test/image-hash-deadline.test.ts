// 取り込みのときの見た目のハッシュの計算の時間の上限（画像の多い下書きで、返事を待たせない）。
// 画像はテストの中で作る架空のもの。データベースは使わない
import type { DraftInput } from "@aletheia/intake";
import { MemoryFileStore } from "@aletheia/storage";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { assertStagedFiles, stageFile, type StagedFile } from "../src/files.ts";
import { addImageHashes } from "../src/image-hash.ts";

async function picture(shade: number): Promise<Uint8Array> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="150">
    <rect width="200" height="150" fill="rgb(${shade},${shade},${shade})"/>
    <circle cx="60" cy="100" r="35" fill="#222"/><rect x="120" y="20" width="60" height="45" fill="#eee"/>
  </svg>`;
  return new Uint8Array(await sharp(Buffer.from(svg)).png().toBuffer());
}

async function stagedImages(files: MemoryFileStore, count: number) {
  const staged: StagedFile[] = [];
  for (let i = 0; i < count; i++) {
    staged.push(
      await stageFile(files, {
        route: "discord",
        routeRef: "test",
        index: i + 1,
        name: `photo-${i + 1}.png`,
        bytes: await picture(100 + i * 10),
        contentType: "image/png",
      }),
    );
  }
  const draft: DraftInput = {
    version: 1,
    post: { classification: "public" },
    assets: staged.map((s, i) => ({
      ref: `image-${i + 1}`,
      media_type: "image",
      sha256: s.sha256,
    })),
  };
  return { staged, draft };
}

describe("取り込みのときの見た目のハッシュ", () => {
  it("時間の上限が無ければ、すべての画像を計算する", async () => {
    const files = new MemoryFileStore();
    const { staged, draft } = await stagedImages(files, 3);
    expect(await addImageHashes(draft, staged, files)).toBe(3);
    expect(draft.assets?.every((a) => typeof a.phash === "string")).toBe(true);
  });

  it("時間の上限を過ぎていれば計算せず、残りを裏の計算に任せる", async () => {
    const files = new MemoryFileStore();
    const { staged, draft } = await stagedImages(files, 3);
    expect(await addImageHashes(draft, staged, files, { deadline: Date.now() - 1 })).toBe(0);
    expect(draft.assets?.some((a) => a.phash)).toBe(false);
  });
});

describe("仮置きのファイルの確認", () => {
  it("多くのファイルを並べて確かめ、仮置きの場所に無いものは番号を示して断る", async () => {
    const files = new MemoryFileStore();
    const { staged } = await stagedImages(files, 12);
    await expect(assertStagedFiles(files, "discord", staged)).resolves.toBeUndefined();
    // 別の経路のファイルが混ざっていれば断る
    const other = await stageFile(files, {
      route: "fetch",
      routeRef: "test",
      index: 1,
      name: "other.png",
      bytes: await picture(50),
      contentType: "image/png",
    });
    await expect(
      assertStagedFiles(files, "discord", [...staged.slice(0, 5), other, ...staged.slice(5)]),
    ).rejects.toThrow("staged_files[5]");
  });
});
