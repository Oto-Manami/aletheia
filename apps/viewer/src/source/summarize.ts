// 下書きから、一覧・承認の画面に出す要点を取り出す
//
// 承認する人に確かめてほしいことを「確認すること」として並べる。
//   - 出典元のアカウント（情報源の設定があるもの。分かっているときも必ず出す。設計書 決定記録 0102）
//   - 日付が無い
//   - 人物への紐付けも、出来事への紐付けも無い（誰・何についての投稿か分からない。ニュースなどは出来事に
//     紐付ければ人物は無くてよい）
//   - 機械が付けた、確信度の低い紐付け・言明（人が「合っている」か「違う」かを決める）
//   - ファンなど第三者の投稿（公開してよいかを決める。決めたことは context.third_party_checked に残す）
// 機械の提案を人が確かめたことは、提案の evidence.reviewed に残す（承認のときに一緒に記録される）

import { type AccountService, postedAccountOf } from "@aletheia/intake/accounts";
import { type DraftInput, draftSchema } from "@aletheia/intake/draft";
import { hasAuthor } from "./tags.ts";

/** これより低い確信度の機械の提案は、確認を促す */
export const LOW_CONFIDENCE = 0.8;

type Proposal = {
  origin?: string | undefined;
  confidence?: number | undefined;
  accepted?: boolean | undefined;
  evidence?: Record<string, unknown> | undefined;
};

export type ReviewItem =
  | {
      key: "account";
      kind: "posted_account";
      service: AccountService;
      /** 下書きにあるアカウント（取得のときに入ったものか、人が選んだもの）。分からなければ null */
      account: string | null;
      resolved: boolean;
    }
  | { key: "date"; kind: "missing_date"; resolved: boolean }
  | { key: "person"; kind: "no_person"; resolved: boolean }
  | { key: "third_party"; kind: "third_party"; resolved: boolean }
  | {
      key: string;
      kind: "low_link" | "low_statement";
      index: number;
      confidence: number;
      /** 人が「合っている」と確かめた */
      confirmed: boolean;
      /** 人が「違う」とした（採用しない） */
      declined: boolean;
      resolved: boolean;
    };

export function isLowConfidence(p: Proposal): boolean {
  return (p.origin ?? "human") !== "human" && (p.confidence ?? 1) < LOW_CONFIDENCE;
}

type Link = NonNullable<DraftInput["links"]>[number];

/** 写真に写っている人（appears）・投稿に登場する人（mentioned）の紐付けか */
export function isPeopleTag(l: Link): boolean {
  return (
    l.to_type === "entity" &&
    ((l.role === "mentioned" && l.from === "post") ||
      (l.role === "appears" && typeof l.from === "object"))
  );
}

export function isReviewed(p: Proposal): boolean {
  return p.evidence?.["reviewed"] === true;
}

function hasDate(draft: DraftInput): boolean {
  return Boolean(draft.post.published_at || draft.post.published_date);
}

function hasPerson(draft: DraftInput): boolean {
  return (draft.links ?? []).some((l) => l.to_type === "entity" && l.accepted !== false);
}

/**
 * 出来事に紐付けている（ニュースなどは、出来事に紐付ければ誰についての投稿かを選ばなくてよい）。
 * 機械の確信度の低い提案は、人が「合っている」と確かめるまで数えない
 */
function hasEvent(draft: DraftInput): boolean {
  return (draft.links ?? []).some(
    (l) =>
      (l.to_type === "event" || l.to_type === "event_item") &&
      l.accepted !== false &&
      (!isLowConfidence(l) || l.evidence?.["reviewed"] === true),
  );
}

/** 誰・何についての投稿かが分かる（人物か出来事に紐付いている） */
function hasSubject(draft: DraftInput): boolean {
  return hasPerson(draft) || hasEvent(draft);
}

/**
 * 確認することの一覧（確かめ終わったものも含む）。
 * 日付と人物は、下書きを開いた時点で足りていれば出さない（ずっと足りているものは確かめなくてよい）。
 * askAccount（情報源の設定）があれば、出典元のアカウントを必ず先頭に出す。発信者が付いているか、持ち主の無い
 * アカウント・分からないことを人が確かめていれば（context.posted_account_checked）、確かめ終わったものにする
 */
export function reviewItems(
  draft: DraftInput,
  initial: DraftInput = draft,
  askAccount: AccountService | null = null,
): ReviewItem[] {
  const items: ReviewItem[] = [];
  if (askAccount) {
    items.push({
      key: "account",
      kind: "posted_account",
      service: askAccount,
      account: postedAccountOf(draft, askAccount),
      resolved: hasAuthor(draft) || draft.context?.["posted_account_checked"] === true,
    });
  }
  if (!hasDate(initial))
    items.push({ key: "date", kind: "missing_date", resolved: hasDate(draft) });
  if (initial.context?.["third_party"] === true) {
    items.push({
      key: "third_party",
      kind: "third_party",
      resolved: draft.context?.["third_party_checked"] === true,
    });
  }
  const proposals = [
    ...(draft.links ?? []).map((p, index) => ({ p, index, kind: "low_link" as const })),
    ...(draft.statements ?? []).map((p, index) => ({ p, index, kind: "low_statement" as const })),
  ];
  for (const { p, index, kind } of proposals) {
    if (!isLowConfidence(p)) continue;
    // 登場する人・写っている人の候補は、承認の画面のタグ付けでその場で決める（確認の項目にしない）
    if (kind === "low_link" && isPeopleTag(p)) continue;
    const declined = p.accepted === false;
    const confirmed = !declined && isReviewed(p);
    items.push({
      key: `${kind === "low_link" ? "links" : "statements"}.${index}`,
      kind,
      index,
      confidence: p.confidence ?? 1,
      confirmed,
      declined,
      resolved: confirmed || declined,
    });
  }
  if (!hasSubject(initial)) {
    items.push({ key: "person", kind: "no_person", resolved: hasSubject(draft) });
  }
  return items;
}

export interface DraftWarning {
  /** 下書きの中の場所（画面で該当の項目を目立たせる） */
  path: (string | number)[];
  message: string;
}

/** まだ確かめていないこと */
export function draftWarnings(
  draft: DraftInput,
  askAccount: AccountService | null = null,
): DraftWarning[] {
  return reviewItems(draft, draft, askAccount)
    .filter((i) => !i.resolved)
    .map((i) => {
      switch (i.kind) {
        case "posted_account":
          return { path: ["context"], message: "出典元のアカウントが決まっていません" };
        case "missing_date":
          return { path: ["post", "published_date"], message: "日付がありません" };
        case "no_person":
          return { path: ["links"], message: "人物・出来事への紐付けがありません" };
        case "third_party":
          return { path: ["post", "classification"], message: "第三者の投稿です" };
        default:
          return {
            path: [i.kind === "low_link" ? "links" : "statements", i.index],
            message: `確信度の低い提案です（${Math.round(i.confidence * 100)}%）`,
          };
      }
    });
}

/** 一覧に出す、確かめることの短い名前（出典元・日付・人物・提案 2 件） */
export function reviewReasons(
  draft: DraftInput,
  askAccount: AccountService | null = null,
): string[] {
  const open = reviewItems(draft, draft, askAccount).filter((i) => !i.resolved);
  const reasons: string[] = [];
  if (!draftSchema.safeParse(draft).success) reasons.push("形の誤り");
  if (open.some((i) => i.kind === "posted_account")) reasons.push("出典元");
  if (open.some((i) => i.kind === "missing_date")) reasons.push("日付");
  if (open.some((i) => i.kind === "no_person")) reasons.push("人物");
  if (open.some((i) => i.kind === "third_party")) reasons.push("公開区分");
  const proposals = open.filter((i) => i.kind === "low_link" || i.kind === "low_statement").length;
  if (proposals > 0) reasons.push(`提案 ${proposals} 件`);
  return reasons;
}

/**
 * 写っている人を確かめていない画像の数（まとめて承認の対象から外す。設計書 決定記録 0081）。
 * 人が選んだ（accepted が true か、人が付けた）写っている人の紐付けがある画像は数えない。
 * chosenOnly（振り分けで残したもの・情報源の設定があるもの）は、本人が写っていない画像は素材にならないので、
 * 写っているかを決めた（採用・却下のどちらかに決まった）画像も数えない（決定記録 0084）
 */
export function untaggedImages(draft: DraftInput, chosenOnly = false): number {
  const tagged = new Set(
    (draft.links ?? [])
      .filter(
        (l) =>
          l.role === "appears" &&
          typeof l.from === "object" &&
          (l.accepted === true || l.origin === "human" || (chosenOnly && l.accepted === false)),
      )
      .map((l) => (l.from as { asset: string }).asset),
  );
  return (draft.assets ?? []).filter((a) => a.media_type === "image" && !tagged.has(a.ref)).length;
}

export function draftTitle(draft: DraftInput): string | null {
  if (draft.post.title) return draft.post.title;
  const body = (draft.assets ?? [])
    .flatMap((a) => a.texts ?? [])
    .find((t) => t.text_type === "body" || t.text_type === "caption");
  if (!body) return null;
  const firstLine = body.content.split("\n")[0]?.trim() ?? "";
  return firstLine.length > 40 ? `${firstLine.slice(0, 40)}…` : firstLine || null;
}
