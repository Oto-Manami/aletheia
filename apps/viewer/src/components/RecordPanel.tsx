// 承認の画面の右側: この記事で記録すること（書いた人・写っている人・本文に出てくる人・公開）
//
// 無料の情報源（公式ブログなど）の投稿は、公開・無料が決まっているので選ばせない。変えたいときは
// 「詳しく見る・直す」から変える。

import { type Availability, type DraftInput, postAvailability } from "@aletheia/intake/draft";
import { Check, X } from "lucide-react";
import { AVAILABILITY_LABELS } from "../format.ts";
import {
  appearsOf,
  authorsOf,
  hasOnlyAuthor,
  imageRefsOf,
  mentionsOf,
  setMention,
  setOnlyAuthor,
} from "../source/tags.ts";
import type { RefLabel } from "../source/types.ts";
import { PersonSelect } from "./PersonSelect.tsx";

export function RecordPanel({
  draft,
  onChange,
  candidates,
  name,
  channelAvailability,
  fixedAuthor,
  readOnly,
}: {
  draft: DraftInput;
  onChange: (d: DraftInput) => void;
  candidates: RefLabel[];
  name: (id: string) => string;
  channelAvailability: string | null;
  /**
   * 書いた人を固定する人物（トークの情報源の持ち主。決定記録 0068）。null は、固定すべき情報源なのに
   * 持ち主が無い。undefined は固定しない情報源
   */
  fixedAuthor?: string | null;
  readOnly: boolean;
}) {
  const authors = authorsOf(draft);
  const mentions = mentionsOf(draft);
  const photos = imageRefsOf(draft);
  // 写っている人ごとの枚数
  const appears = new Map<string, number>();
  for (const ref of photos) {
    for (const p of appearsOf(draft, ref)) appears.set(p, (appears.get(p) ?? 0) + 1);
  }
  // 承認したときの有料・無料（情報源と同じ・人が選んでいない無料は、情報源に従う）
  const availability = channelAvailability
    ? (postAvailability(draft.post, channelAvailability as Availability) ?? channelAvailability)
    : (draft.post.availability ?? null);
  const fixedPublic =
    channelAvailability === "free" &&
    draft.post.classification === "public" &&
    availability === "free";

  return (
    <section className="record" aria-labelledby="record-title">
      <h3 id="record-title" className="column-title">
        この記事で記録すること
      </h3>

      <dl className="record-list">
        <dt>書いた人</dt>
        <dd>
          {authors.length > 0 ? authors.map(name).join("・") : "（なし）"}
          {fixedAuthor === null && (
            <p className="author-warning" role="alert">
              この情報源に持ち主（発信者の人物）が設定されていないため、承認できません。情報源の持ち主を設定してください。
            </p>
          )}
          {fixedAuthor && !hasOnlyAuthor(draft, fixedAuthor) && (
            <p className="author-warning" role="alert">
              トークの書いた人は、情報源の持ち主（{name(fixedAuthor)}）1
              人だけにしてください。このままでは承認できません。
              {!readOnly && (
                <button
                  type="button"
                  className="button small"
                  onClick={() => onChange(setOnlyAuthor(draft, fixedAuthor))}
                >
                  持ち主を書いた人にする
                </button>
              )}
            </p>
          )}
        </dd>

        {photos.length > 0 && (
          <>
            <dt>写っている人</dt>
            <dd>
              {appears.size === 0 ? (
                <span className="quiet">まだ印がありません（写真を押して付けます）</span>
              ) : (
                <span className="record-appears">
                  {[...appears].map(([p, n]) => (
                    <span key={p}>
                      {name(p)} <span className="quiet">{n} 枚</span>
                    </span>
                  ))}
                </span>
              )}
            </dd>
          </>
        )}

        <dt>本文に出てくる人</dt>
        <dd>
          <div className="record-people" role="group" aria-label="本文に出てくる人">
            {mentions.length === 0 && <span className="quiet">いません</span>}
            {mentions.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`person-chip ${m.on ? "is-on" : "is-off"}`}
                aria-pressed={m.on}
                disabled={readOnly}
                title={m.on ? "押すと外します" : "外しました。押すと戻します"}
                onClick={() => onChange(setMention(draft, m.id, !m.on))}
              >
                {m.on ? <Check size={12} aria-hidden="true" /> : <X size={12} aria-hidden="true" />}
                {name(m.id)}
              </button>
            ))}
            <PersonSelect
              candidates={candidates}
              exclude={mentions.filter((m) => m.on).map((m) => m.id)}
              label="本文に出てくる人を足す"
              disabled={readOnly}
              onPick={(id) => onChange(setMention(draft, id, true))}
            />
          </div>
        </dd>

        <dt>公開</dt>
        <dd>
          {fixedPublic ? (
            "公開・無料"
          ) : (
            <>
              {draft.post.classification === "public" ? "公開" : "非公開"}
              {availability && availability !== "free" && `・${AVAILABILITY_LABELS[availability]}`}
            </>
          )}
        </dd>
      </dl>
    </section>
  );
}
