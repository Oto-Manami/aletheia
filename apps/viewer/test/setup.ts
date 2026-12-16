// テストごとに、タブの中で覚えた画面のデータを捨てる（テストごとに架空のデータが違うため。決定記録 0062）
import { configure } from "@testing-library/react";
import { afterEach } from "vitest";
import { clearLoadCache } from "../src/load-cache.ts";

// 画面が出るのを待つ時間。既定の 1 秒では、CI の遅い機械で描画が間に合わずに落ちることがある
configure({ asyncUtilTimeout: 5000 });

afterEach(() => {
  clearLoadCache();
});
