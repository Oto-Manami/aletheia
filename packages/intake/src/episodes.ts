// 番組告知の下書きから、作品と回を規則で決める（設計書 決定記録 0090）
//
// 番組告知の決まった形の投稿（決定記録 0073）は、下書きの記録（context）に出どころの名前（source_name）と
// 回の題名（episode_title）を持つ。送る側が回の規則を当ててよいと印（broadcast_episode: true）を付けた下書き
// だけ、そこから作品と回の番号・配信日を読む。規則だけで読む（AI は使わない）。
// 作品の名前はデータから受け取り、コードには書かない。
//
// 例（題名はすべて架空）:
// - 出どころ「見本番組」・回の題名「【26/7/6配信】#370」 → 作品「見本番組」・#370・2026-07-06
// - 出どころ「配信サービス」・回の題名「見本番組 第12話」 → 題名に名前のある作品「見本番組」・#12

import type { DraftInput } from "./draft.ts";
import { nameKey, workKeys } from "./titles.ts";

/** 回の題名から読んだ回の番号と配信日 */
export interface EpisodeMarks {
  number: number | null;
  /** 配信日（JST の暦日。YYYY-MM-DD） */
  date: string | null;
}

const NUMBER_PATTERNS = [/#\s*(\d+)/, /第\s*(\d+)\s*話/, /第\s*(\d+)\s*回/];
const AIR_DATE = /【\s*(\d{2})\s*\/\s*(\d{1,2})\s*\/\s*(\d{1,2})\s*配信\s*】/;

/** 回の題名から、回の番号（#370・第370話・第370回）と配信日（【26/7/6配信】）を読む */
export function episodeMarks(title: string): EpisodeMarks {
  const text = title.normalize("NFKC");
  let number: number | null = null;
  for (const re of NUMBER_PATTERNS) {
    const m = re.exec(text);
    if (m) {
      const n = Number(m[1]);
      if (Number.isSafeInteger(n) && n <= 1_000_000) number = n;
      break;
    }
  }
  let date: string | null = null;
  const d = AIR_DATE.exec(text);
  if (d) {
    const y = 2000 + Number(d[1]);
    const mo = Number(d[2]);
    const day = Number(d[3]);
    const t = new Date(Date.UTC(y, mo - 1, day));
    if (t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === day) {
      date = `${y}-${String(mo).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    }
  }
  return { number, date };
}

/** 回への紐付けの役割。告知は about、回の本体（本編の動画）は part_of（設計書 決定記録 0091） */
export type EpisodeRole = "about" | "part_of";

/** 番組告知の下書きの手がかり（下書きの記録から読む）。番組告知でなければ null */
export interface BroadcastHint extends EpisodeMarks {
  sourceName: string;
  episodeTitle: string;
  /** 下書きの記録の episode_role。無い・知らない値なら about */
  role: EpisodeRole;
}

/**
 * 下書きの記録から、番組告知の手がかりを読む。回の規則の印（broadcast_episode: true）・出どころの名前・
 * 回の題名が無いか、回の番号も配信日も読めなければ null
 */
export function broadcastHint(draft: Pick<DraftInput, "context">): BroadcastHint | null {
  const context = draft.context ?? {};
  if (context["broadcast_episode"] !== true) return null;
  const sourceName = context["source_name"];
  const episodeTitle = context["episode_title"];
  if (typeof sourceName !== "string" || typeof episodeTitle !== "string") return null;
  const marks = episodeMarks(episodeTitle);
  if (marks.number === null && marks.date === null) return null;
  const role: EpisodeRole = context["episode_role"] === "part_of" ? "part_of" : "about";
  return { sourceName, episodeTitle, ...marks, role };
}

/** 照らす作品（楽曲・シングルなどは除いて渡す） */
export interface EpisodeWork {
  id: string;
  name: string;
  aliases: readonly string[];
}

/**
 * 作品を決める。出どころの名前が作品の名前・別名と同じならその作品。違えば、回の題名に名前・別名を含む作品
 * （いちばん長い名前で合うもの。同じ長さで 2 つ以上なら決めない）。決まらなければ null
 */
export function matchBroadcastWork<W extends EpisodeWork>(
  hint: Pick<BroadcastHint, "sourceName" | "episodeTitle">,
  works: readonly W[],
): W | null {
  const keyed = works.map((work) => ({ work, keys: workKeys(work.name, work.aliases) }));
  const sourceK = nameKey(hint.sourceName);
  const exact = keyed.filter(({ keys }) => keys.includes(sourceK));
  if (exact.length === 1) return exact[0]!.work;
  if (exact.length > 1) return null;
  const titleK = nameKey(hint.episodeTitle);
  const inTitle = keyed
    .map(({ work, keys }) => ({
      work,
      length: Math.max(0, ...keys.filter((k) => titleK.includes(k)).map((k) => k.length)),
    }))
    .filter((c) => c.length > 0)
    .sort((a, b) => b.length - a.length);
  const [first, second] = inTitle;
  if (!first || (second && second.length === first.length)) return null;
  return first.work;
}

/**
 * 投稿の日付が空なら、回の題名の配信日（JST の暦日）を入れる。日付・日時が既にあれば変えない。
 * 配信日が読めなければそのまま返す
 */
export function withBroadcastDate(draft: DraftInput, hint: Pick<EpisodeMarks, "date">): DraftInput {
  if (hint.date === null || draft.post.published_date || draft.post.published_at) return draft;
  return {
    ...draft,
    post: { ...draft.post, published_date: hint.date, published_date_precision: "day" },
  };
}

/** 規則が付けた、番組告知の回への紐付けの根拠 */
export const BROADCAST_EPISODE_RULE = "broadcast_episode";

/** 下書きに、回への紐付け（既定は about）の候補を足す。同じ回への紐付けが既にあれば足さない */
export function withEpisodeLink(
  draft: DraftInput,
  eventId: string,
  evidence: Record<string, unknown>,
  role: EpisodeRole = "about",
): DraftInput {
  const links = draft.links ?? [];
  if (links.some((l) => l.from === "post" && l.to_type === "event" && l.to_id === eventId)) {
    return draft;
  }
  return {
    ...draft,
    links: [
      ...links,
      {
        from: "post",
        to_type: "event",
        to_id: eventId,
        role,
        origin: "rule",
        confidence: 1,
        accepted: true,
        evidence: { rule: BROADCAST_EPISODE_RULE, ...evidence },
      },
    ],
  };
}
