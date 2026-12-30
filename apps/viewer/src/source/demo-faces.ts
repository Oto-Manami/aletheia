// 見本の「お手本（参照）を育てるのを試した結果」（決定記録 0100）。人物も数も架空
import { PEOPLE, REFS } from "./demo-data.ts";
import type { FaceLearningRun } from "./types.ts";

const label = (id: string) => REFS.find((r) => r.id === id)?.label ?? id;

export const DEMO_FACE_RUNS: FaceLearningRun[] = [
  {
    id: "f3000000-0000-4000-8000-000000000002",
    triedAt: "2026-10-12T05:41:00+09:00",
    adopted: true,
    judged: 200,
    nextAfter: 30,
    holdoutFaces: 40,
    taggedPeople: 120,
    results: {
      official: { hits: 24, wrong: 11, missed: 3, found: 96 },
      current: { hits: 27, wrong: 8, missed: 2, found: 102 },
      candidate: { hits: 30, wrong: 4, missed: 1, found: 111 },
    },
    people: [
      {
        label: label(PEOPLE.hanako),
        references: 20,
        negatives: 6,
        faces: 18,
        hits: { official: 16, current: 17, candidate: 18 },
        wrong: { official: 6, current: 4, candidate: 1 },
        tagged: 80,
        found: { official: 68, current: 71, candidate: 76 },
      },
      {
        label: label(PEOPLE.sakura),
        references: 9,
        negatives: 4,
        faces: 14,
        hits: { official: 8, current: 10, candidate: 12 },
        wrong: { official: 5, current: 4, candidate: 3 },
        tagged: 24,
        found: { official: 16, current: 18, candidate: 20 },
      },
    ],
  },
  {
    id: "f3000000-0000-4000-8000-000000000001",
    triedAt: "2026-10-05T05:41:00+09:00",
    adopted: false,
    judged: 150,
    nextAfter: 30,
    holdoutFaces: 31,
    taggedPeople: 110,
    results: {
      official: { hits: 19, wrong: 8, missed: 2, found: 88 },
      current: { hits: 21, wrong: 6, missed: 2, found: 94 },
      candidate: { hits: 20, wrong: 6, missed: 3, found: 94 },
    },
    people: [],
  },
];
