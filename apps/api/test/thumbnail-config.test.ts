// 縮めた画像の R2 の設定（設計書 決定記録 0086。データベースを使わない）
import { describe, expect, it } from "vitest";
import { loadConfig, thumbnailR2Of } from "../src/config.ts";

const base = {
  DATABASE_URL: "postgresql://localhost/x",
  API_SERVICE_TOKEN: "test-service-token-0123456789abcdef",
  SUPABASE_JWKS_URL: "https://example.test/jwks",
};
const r2 = {
  THUMBNAIL_R2_ACCOUNT_ID: "account",
  THUMBNAIL_R2_ACCESS_KEY_ID: "key-id",
  THUMBNAIL_R2_SECRET_ACCESS_KEY: "secret",
  THUMBNAIL_R2_BUCKET: "thumbs",
};

describe("縮めた画像の R2 の設定", () => {
  it("4 つそろえると使い、無ければ使わない", () => {
    expect(thumbnailR2Of(loadConfig({ ...base, ...r2 }))).toEqual({
      accountId: "account",
      accessKeyId: "key-id",
      secretAccessKey: "secret",
      bucket: "thumbs",
    });
    expect(thumbnailR2Of(loadConfig(base))).toBeNull();
  });

  it("一部だけのときは、足りないものを挙げて断る", () => {
    const partial = { ...base, ...r2, THUMBNAIL_R2_BUCKET: "" };
    expect(() => loadConfig(partial)).toThrow("THUMBNAIL_R2_BUCKET");
  });
});
