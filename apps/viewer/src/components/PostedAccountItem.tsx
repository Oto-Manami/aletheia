// 確認すること: 出典元のアカウント（どのアカウントの投稿か。設計書 決定記録 0102）
//
// 情報源の設定（ask_account）がある下書きに必ず出す。持ち主の分かるアカウントは規則で入っているので、見せるだけに
// して選び直せるようにする。分からないものは、登録されているアカウントから選ぶか、アカウント名を書く。

import type { DraftInput } from "@aletheia/intake/draft";
import { useId, useState } from "react";
import { groupPostedAccounts, typedAccount } from "../source/posted-accounts.ts";
import type { ReviewItem } from "../source/summarize.ts";
import { authorsOf, setPostedAccount } from "../source/tags.ts";
import type { ArchiveSource, PostedAccount, RefLabel } from "../source/types.ts";
import { useLoad } from "../use-load.ts";

/** 選ぶ欄の「一覧に無いアカウント」の値（アカウント名と重ならないよう、使えない文字にする） */
const OTHER = "*";

export function PostedAccountItem({
  draft,
  item,
  labels,
  source,
  readOnly,
  onChange,
  onLabel,
}: {
  draft: DraftInput;
  item: Extract<ReviewItem, { kind: "posted_account" }>;
  labels: Map<string, string>;
  source: ArchiveSource;
  readOnly: boolean;
  onChange: (d: DraftInput) => void;
  onLabel: (ref: RefLabel) => void;
}) {
  const id = useId();
  const [changing, setChanging] = useState(false);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  const { service, account } = item;
  const [loaded] = useLoad(
    () => source.listPostedAccounts(service),
    [source, service],
    [],
    `posted-accounts:${service}`,
  );
  const accounts = loaded.status === "ready" ? loaded.data : [];
  // 下書きを取り込んだ後に持ち主が登録されたアカウント（選び直さずに 1 回で決められる）
  const registered = account ? accounts.filter((a) => a.account === account) : [];

  const decide = (name: string | null, owner: PostedAccount | null) => {
    if (owner) onLabel({ id: owner.ownerId, type: "entity", label: owner.ownerName });
    onChange(setPostedAccount(draft, service, { account: name, ownerId: owner?.ownerId ?? null }));
    setChanging(false);
    setTyping(false);
    setTyped("");
  };
  /** 手で書いたアカウント。登録されていれば持ち主も付ける（持ち主が 2 つあるときは決めない） */
  const name = typedAccount(typed);
  const decideTyped = () => {
    if (!name) return;
    const owners = accounts.filter((a) => a.account === name);
    decide(name, owners.length === 1 ? owners[0]! : null);
  };

  if (item.resolved && !changing) {
    const owners = authorsOf(draft).map((a) => labels.get(a) ?? "読み込んでいます");
    return (
      <>
        <p className="check-title">出典元のアカウント</p>
        <p className="check-answer">
          <span>
            {account ? (
              <>
                <strong>@{account}</strong>
                {owners.length > 0 ? `（${owners.join("・")}）` : "（持ち主の登録なし）"}
              </>
            ) : owners.length > 0 ? (
              owners.join("・")
            ) : (
              "分からない"
            )}
          </span>
          {!readOnly && (
            <button type="button" className="link-button" onClick={() => setChanging(true)}>
              選び直す
            </button>
          )}
        </p>
      </>
    );
  }

  return (
    <>
      <p className="check-title">出典元のアカウントを選ぶ</p>
      <p className="check-desc">
        {registered.length > 0
          ? `@${account} の持ち主が、この下書きにまだ付いていません。`
          : account
            ? `@${account} は、誰のアカウントか登録されていません。このまま記録するか、別のアカウントを選んでください。`
            : "どのアカウントの投稿か分かりません。元の投稿で確かめて、選んでください。"}
      </p>
      <div className="check-inline posted-account">
        <label htmlFor={id} className="visually-hidden">
          出典元のアカウント
        </label>
        <select
          id={id}
          value={typing ? OTHER : ""}
          disabled={readOnly || loaded.status === "loading"}
          onChange={(e) => {
            const value = e.target.value;
            setTyping(value === OTHER);
            const chosen = accounts[Number(value)];
            if (value !== "" && value !== OTHER && chosen) decide(chosen.account, chosen);
          }}
        >
          <option value="">
            {loaded.status === "loading" ? "読み込んでいます" : "アカウントを選ぶ"}
          </option>
          {groupPostedAccounts(accounts).map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.accounts.map((a) => (
                <option key={`${a.account}:${a.ownerId}`} value={accounts.indexOf(a)}>
                  {a.ownerName}（@{a.account}）
                </option>
              ))}
            </optgroup>
          ))}
          <option value={OTHER}>一覧に無いアカウントを書く</option>
        </select>
        {typing && (
          <form
            className="posted-account-typed"
            onSubmit={(e) => {
              e.preventDefault();
              decideTyped();
            }}
          >
            <input
              aria-label="アカウント名"
              placeholder="アカウント名（@ の後ろ）"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={typed}
              disabled={readOnly}
              onChange={(e) => setTyped(e.target.value)}
            />
            <button type="submit" className="button" disabled={readOnly || !name}>
              決める
            </button>
          </form>
        )}
      </div>
      {loaded.status === "error" && (
        <p className="error" role="alert">
          アカウントの一覧を読めませんでした: {loaded.error.message}
        </p>
      )}
      <div className="check-buttons">
        {registered.map((a) => (
          <button
            key={a.ownerId}
            type="button"
            className="button"
            disabled={readOnly}
            onClick={() => decide(a.account, a)}
          >
            {a.ownerName}（@{a.account}）にする
          </button>
        ))}
        {account && registered.length === 0 && loaded.status !== "loading" && !changing && (
          <button
            type="button"
            className="button"
            disabled={readOnly}
            onClick={() => decide(account, null)}
          >
            @{account} のまま記録する
          </button>
        )}
        <button
          type="button"
          className="button"
          disabled={readOnly}
          onClick={() => decide(null, null)}
        >
          分からない
        </button>
        {changing && (
          <button
            type="button"
            className="link-button"
            onClick={() => {
              setChanging(false);
              setTyping(false);
            }}
          >
            やめる
          </button>
        )}
      </div>
    </>
  );
}
