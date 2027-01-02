// 投稿したアカウントから、発信者（作品・人物・グループ）を規則で決める（設計書 決定記録 0078）
//
// X・YouTube・TikTok・Instagram の投稿は、アカウントに関係なくサービスごとの情報源に入る（決定記録 0047）。
// 投稿したアカウントは下書きの文脈（context）に残っているので、それを「サービス:アカウント」の形にそろえる。
// どのアカウントが誰のものかは、エンティティの属性 accounts に持つ（コードには書かない）。

import type { DraftInput } from "./draft.ts";

/** 投稿したアカウントの置き場（下書きの文脈のキーと、アカウントの項目。人が選んだものは先頭に入れる） */
const ACCOUNT_FIELDS = {
  x: ["x_author", ["screen_name"]],
  youtube: ["youtube_channel", ["handle", "id"]],
  tiktok: ["tiktok_author", ["handle"]],
  instagram: ["instagram_author", ["username"]],
} as const satisfies Record<string, readonly [string, readonly [string, ...string[]]]>;

export type AccountService = keyof typeof ACCOUNT_FIELDS;

const SERVICES = Object.keys(ACCOUNT_FIELDS) as AccountService[];

const lower = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== ""
    ? value.trim().replace(/^@/, "").toLowerCase()
    : null;

/**
 * 下書きの文脈から、投稿したアカウントを「サービス:アカウント」（小文字。先頭の @ は外す）で返す。
 * YouTube はハンドルとチャンネル ID の両方を返す
 */
export function postedAccounts(draft: Pick<DraftInput, "context">): string[] {
  const ctx: Record<string, unknown> = draft.context ?? {};
  return SERVICES.flatMap((service) => {
    const [key, names] = ACCOUNT_FIELDS[service];
    const value = ctx[key];
    if (!value || typeof value !== "object") return [];
    return names.flatMap((name) => {
      const account = lower((value as Record<string, unknown>)[name]);
      return account ? [`${service}:${account}`] : [];
    });
  });
}

/**
 * 情報源の設定（channels.config.ask_account）のうち、投稿したアカウントを承認の画面で必ず確かめるサービス
 * （設計書 決定記録 0102）。設定が無い・知らないサービスなら null
 */
export function askAccountConfig(config: unknown): AccountService | null {
  if (typeof config !== "object" || config === null) return null;
  const value = (config as { ask_account?: unknown }).ask_account;
  return SERVICES.find((s) => s === value) ?? null;
}

/** 下書きの文脈にある、そのサービスのアカウント（「サービス:」は付けない）。無ければ null */
export function postedAccountOf(
  draft: Pick<DraftInput, "context">,
  service: AccountService,
): string | null {
  const prefix = `${service}:`;
  return (
    postedAccounts(draft)
      .find((a) => a.startsWith(prefix))
      ?.slice(prefix.length) ?? null
  );
}

/** 人が選んだアカウントを、下書きの文脈に入れる（null なら消す）。取得のときと同じ場所に入れる */
export function withPostedAccount<T extends Pick<DraftInput, "context">>(
  draft: T,
  service: AccountService,
  account: string | null,
): T {
  const [key, [name]] = ACCOUNT_FIELDS[service];
  const context: Record<string, unknown> = { ...draft.context };
  if (account === null) delete context[key];
  else context[key] = { [name]: account };
  return { ...draft, context };
}

/** 属性 accounts の 1 つを、比べる形（小文字。アカウントの先頭の @ は外す）にそろえる */
export function normalizeAccount(value: string): string | null {
  const m = /^([a-z]+):@?(.+)$/i.exec(value.trim());
  return m ? `${m[1]!.toLowerCase()}:${m[2]!.toLowerCase()}` : null;
}
