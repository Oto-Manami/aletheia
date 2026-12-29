// 動画の場面の小さい画像（設計書 決定記録 0097）。場面の画像は、何枚かを 1 枚に並べた画像で受け取り、
// その中の 1 枚分だけを見せる

import { type CSSProperties, useEffect, useState } from "react";
import { useApp } from "../context.tsx";
import type { SceneSheet } from "../source/types.ts";

/** 並べた画像の URL。読めなかった・まだのものは undefined */
export function useSceneSheets(
  sha256: string,
  version: string | null,
  numbers: readonly number[],
): Map<number, string> {
  const { source } = useApp();
  const [urls, setUrls] = useState<Map<number, string>>(new Map());
  const key = numbers.join(",");
  useEffect(() => {
    let stopped = false;
    const releases: (() => void)[] = [];
    const load = async () => {
      for (const n of key === "" ? [] : key.split(",").map(Number)) {
        const loaded = await source.sceneSheet?.(sha256, n, version);
        if (!loaded) continue;
        if (stopped) return loaded.release();
        releases.push(loaded.release);
        setUrls((prev) => new Map(prev).set(n, loaded.url));
      }
    };
    void load();
    return () => {
      stopped = true;
      for (const release of releases) release();
    };
  }, [source, sha256, version, key]);
  return urls;
}

/** 通し番号の場面が、何枚目の画像の何番目にあるか */
export function tilePlace(
  sheets: readonly SceneSheet[],
  scene: number,
): { sheet: number; index: number } | null {
  let rest = scene;
  for (const [n, s] of sheets.entries()) {
    if (rest < s.count) return { sheet: n, index: rest };
    rest -= s.count;
  }
  return null;
}

/** 並べた画像のうち、index 番目だけを見せる見た目 */
export function tileStyle(
  sheet: SceneSheet,
  index: number,
  url: string | undefined,
): CSSProperties {
  const box: CSSProperties = {
    aspectRatio: `${sheet.tileWidth} / ${sheet.tileHeight}`,
    // 縦長の動画は、並びの高さが伸びすぎないように細くする
    ...(sheet.tileHeight > sheet.tileWidth ? { width: "60%", margin: "0 auto" } : {}),
  };
  if (!url) return box;
  const rows = Math.ceil(sheet.count / sheet.columns);
  const column = index % sheet.columns;
  const row = Math.floor(index / sheet.columns);
  const at = (n: number, total: number) => (total > 1 ? `${(n / (total - 1)) * 100}%` : "0%");
  return {
    ...box,
    backgroundImage: `url("${url}")`,
    backgroundSize: `${sheet.columns * 100}% ${rows * 100}%`,
    backgroundPosition: `${at(column, sheet.columns)} ${at(row, rows)}`,
  };
}
