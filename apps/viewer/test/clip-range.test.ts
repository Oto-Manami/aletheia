// 切り抜きの範囲の動かし方（設計書 決定記録 0097）。場面は 10 秒ずつの架空のもの
import { describe, expect, it } from "vitest";
import {
  clock,
  initialRange,
  lengthLabel,
  nudge,
  pickScene,
  selectedScenes,
} from "../src/clip-range.ts";
import type { VideoAppearance, VideoClip } from "../src/source/types.ts";

const scenes = Array.from({ length: 6 }, (_, i) => ({
  startMs: i * 10_000,
  endMs: (i + 1) * 10_000,
  people: [],
}));
const range = (from: number, to: number) => ({ startMs: from * 1000, endMs: to * 1000 });

describe("切り抜きの範囲", () => {
  it("外の場面を押すと、そこまで広がる", () => {
    expect(pickScene(scenes, range(20, 30), 0)).toEqual(range(0, 30));
    expect(pickScene(scenes, range(20, 30), 4)).toEqual(range(20, 50));
  });

  it("中の場面を押すと、近い方の端がそこに合う", () => {
    expect(pickScene(scenes, range(0, 60), 1)).toEqual(range(10, 60));
    expect(pickScene(scenes, range(0, 60), 4)).toEqual(range(0, 50));
  });

  it("範囲が無ければ、その場面だけを選ぶ", () => {
    expect(pickScene(scenes, null, 3)).toEqual(range(30, 40));
    expect(pickScene(scenes, null, 99)).toBeNull();
  });

  it("範囲と少しでも重なる場面を、選ばれた場面とする", () => {
    expect(selectedScenes(scenes, range(15, 31))).toEqual({ first: 1, last: 3 });
    expect(selectedScenes(scenes, range(10, 20))).toEqual({ first: 1, last: 1 });
    expect(selectedScenes(scenes, null)).toBeNull();
  });

  it("端は、前後の場面の区切りに 1 つずつ動く。無くなるほどは縮まない", () => {
    expect(nudge(scenes, range(15, 40), "start", -1)).toEqual(range(10, 40));
    expect(nudge(scenes, range(15, 40), "start", 1)).toEqual(range(20, 40));
    expect(nudge(scenes, range(20, 40), "end", 1)).toEqual(range(20, 50));
    expect(nudge(scenes, range(20, 30), "end", -1)).toEqual(range(20, 30));
    expect(nudge(scenes, range(0, 60), "end", 1)).toEqual(range(0, 60));
  });

  it("途中まで残した出番は、その続きから選ぶ", () => {
    const a = { id: "a", startMs: 0, endMs: 40_000 } as VideoAppearance;
    const clip = (appearanceId: string, endMs: number) => ({ appearanceId, endMs }) as VideoClip;
    expect(initialRange(a, [])).toEqual(range(0, 40));
    expect(initialRange(a, [clip("a", 15_000), clip("b", 30_000)])).toEqual(range(15, 40));
    // 最後まで残してあれば、同じ範囲を 2 度残さないように空にする
    expect(initialRange(a, [clip("a", 40_000)])).toBeNull();
  });

  it("時刻と長さの表し方", () => {
    expect(clock(65_400)).toBe("1:05");
    expect(clock(3_723_000)).toBe("1:02:03");
    expect(lengthLabel(12_000)).toBe("12 秒");
    expect(lengthLabel(185_000)).toBe("3 分 5 秒");
    expect(lengthLabel(120_000)).toBe("2 分");
  });
});
