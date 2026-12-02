// 承認のときの画像の規則（設計書 決定記録 0035・0037・0040・0084）
//
// 次のものは、本人（蓄積対象の人物）が写っていると付けた画像・動画（本人への appears を採用したもの）だけを
// 素材として残す。ほかのメンバーだけが写っている画像は残さない（決定記録 0084）。記事のページ（webpage）・
// 本文（text）などはすべて残す（動画を含めたのは決定記録 0057）。
// - 振り分け（全件を取り込む経路。メンバーのブログ・公式サイトのニュースなど）で「言及あり」として残したもの
// - 情報源の設定（channels.config.chosen_images_only = true）があるもの。経路を問わない（Discord の入口を含む）
// それ以外（本人のブログ・人が送った下書きなど）は、すべての画像を残す。
// どの画面から承認しても（振り分け・承認の画面）この規則を通るよう、承認の処理で当てる。

import type { Database } from "@aletheia/db/client";
import { sql } from "kysely";
import type { Draft } from "./draft.ts";

/** 情報源の設定のうち、写っている人を付けた画像だけを残すかの印（決定記録 0040） */
export function chosenImagesOnlyConfig(config: unknown): boolean {
  return (
    typeof config === "object" &&
    config !== null &&
    (config as { chosen_images_only?: unknown }).chosen_images_only === true
  );
}

/**
 * この下書きが、写っている人を付けた画像だけを残すものか。振り分けで「言及あり」として残した記録があるか、
 * 情報源の設定があれば true
 */
export async function usesChosenImagesOnly(
  db: Pick<Database, "selectFrom">,
  intake: { channel_id: string; external_id: string },
): Promise<boolean> {
  const channel = await db
    .selectFrom("channels")
    .select("config")
    .where("id", "=", intake.channel_id)
    .executeTakeFirst();
  if (chosenImagesOnlyConfig(channel?.config)) return true;
  const triaged = await db
    .selectFrom("coverage_checks")
    .select("id")
    .where("channel_id", "=", intake.channel_id)
    .where("external_id", "=", intake.external_id)
    .where("result", "=", "mention")
    .executeTakeFirst();
  return triaged !== undefined;
}

/** 写っている人を付けて選ぶ素材（画像と動画。決定記録 0057） */
export const CHOSEN_MEDIA_TYPES: readonly string[] = ["image", "video"];

/** 蓄積対象の人物（本人）の ID。画像を残すかを決めるのに使う（決定記録 0084） */
export async function archiveSubjectIds(db: Pick<Database, "selectFrom">): Promise<Set<string>> {
  const rows = await db
    .selectFrom("entities")
    .select("id")
    .where("type", "=", "person")
    .where("merged_into", "is", null)
    .where(sql<boolean>`attributes @> '{"archive_subject": true}'`)
    .execute();
  return new Set(rows.map((r) => r.id));
}

/** 素材にする印になる役割: 写っている人・撮影した人（設計書 決定記録 0084・0089） */
const KEEP_ROLES: readonly string[] = ["appears", "photographer"];

/**
 * 本人が写っている・本人が撮影したと付けていない画像・動画を、下書きの素材から外す。外した素材から出ている
 * 紐付けも外す。subjectIds が空（蓄積対象の人物が決まっていない）なら、写っている人・撮影した人（誰でも）を
 * 付けたものを残す。
 * 外さなかった素材のファイル（仮置き）は承認の後に保存し、外した素材のファイル（動画の表紙の画像を含む）は
 * 保存せずに消す（apps/api の finalizeApprovedFiles）
 */
export function onlyChosenImages(draft: Draft, subjectIds: ReadonlySet<string> = new Set()): Draft {
  const assetOf = (l: Draft["links"][number]) => (l.from === "post" ? null : l.from.asset);
  const chosen = new Set(
    draft.links
      .filter(
        (l) =>
          KEEP_ROLES.includes(l.role) &&
          l.accepted !== false &&
          (subjectIds.size === 0 || subjectIds.has(l.to_id)),
      )
      .map(assetOf),
  );
  const dropped = new Set(
    draft.assets
      .filter((a) => CHOSEN_MEDIA_TYPES.includes(a.media_type) && !chosen.has(a.ref))
      .map((a) => a.ref),
  );
  if (dropped.size === 0) return draft;
  return {
    ...draft,
    assets: draft.assets.filter((a) => !dropped.has(a.ref)),
    links: draft.links.filter((l) => {
      const ref = assetOf(l);
      return ref === null || !dropped.has(ref);
    }),
    // 外した画像を根拠にしていた言明は、言明は残して根拠の指し先だけを外す
    statements: draft.statements.map((s) =>
      s.evidence_asset && dropped.has(s.evidence_asset) ? { ...s, evidence_asset: undefined } : s,
    ),
  };
}
