// 出典元のアカウントを選ぶ欄の候補（設計書 決定記録 0102）

import { type AccountService, normalizeAccount } from "@aletheia/intake/accounts";
import type { PostedAccount } from "./types.ts";

export interface AccountOwnerRow {
  id: string;
  type: string;
  canonical_name: string;
  /** エンティティの属性 accounts（「サービス:アカウント」の配列） */
  accounts: unknown;
}

/** エンティティの属性 accounts から、そのサービスのアカウントを取り出す（行の並びのまま） */
export function postedAccountsOf(
  rows: readonly AccountOwnerRow[],
  service: AccountService,
): PostedAccount[] {
  const prefix = `${service}:`;
  return rows.flatMap((r) => {
    const keys = (Array.isArray(r.accounts) ? r.accounts : []).flatMap((value: unknown) => {
      const key = typeof value === "string" ? normalizeAccount(value) : null;
      return key?.startsWith(prefix) ? [key.slice(prefix.length)] : [];
    });
    return [...new Set(keys)].map((account) => ({
      account,
      ownerId: r.id,
      ownerName: r.canonical_name,
      ownerType: r.type,
    }));
  });
}

const OWNER_GROUPS = [
  { type: "group", label: "グループ" },
  { type: "work", label: "作品（雑誌・番組など）" },
  { type: "organization", label: "組織（イベントの主催・企業など）" },
  { type: "person", label: "人物" },
] as const;

/** 選ぶ欄のまとまり（グループ・作品・組織・人物・そのほか）。空のまとまりは出さない */
export function groupPostedAccounts(
  accounts: readonly PostedAccount[],
): { label: string; accounts: PostedAccount[] }[] {
  const known = new Set<string>(OWNER_GROUPS.map((g) => g.type));
  return [
    ...OWNER_GROUPS.map((g) => ({
      label: g.label,
      accounts: accounts.filter((a) => a.ownerType === g.type),
    })),
    { label: "そのほか", accounts: accounts.filter((a) => !known.has(a.ownerType)) },
  ].filter((g) => g.accounts.length > 0);
}

/** 手で書いたアカウント名をそろえる（前後の空白と先頭の @ を外し、小文字にする）。名前の形でなければ null */
export function typedAccount(value: string): string | null {
  const name = value.trim().replace(/^@/, "").toLowerCase();
  return /^[\p{L}\p{N}._-]+$/u.test(name) ? name : null;
}
