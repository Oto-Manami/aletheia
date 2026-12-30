// 承認の処理の検査
import { randomUUID } from "node:crypto";
import { seed } from "@aletheia/db/testing/fixtures";
import { insert, type Queryable } from "@aletheia/db/testing/sql";
import { describe, expect, it } from "vitest";
import { sql } from "kysely";
import {
  APPROVAL_LOCK,
  approveIntake,
  approveIntakeIn,
  type DraftInput,
  holdIntakeIn,
  IntakeError,
  rejectIntakeIn,
  undoApprovalIn,
} from "../src/index.ts";
import { db, expectFailure, withTrx } from "./helpers.ts";

type Seed = Awaited<ReturnType<typeof seed>>;

/** 本人のブログ 1 記事（本文 + 写真 2 枚）の下書き。架空のデータ */
function blogDraft(d: Seed): DraftInput {
  return {
    version: 1,
    post: {
      title: "お菓子の日",
      published_at: "2026-10-12T21:30:00+09:00",
      published_date: "2026-10-12",
      published_date_precision: "day",
      url: "https://example.com/blog/9001",
      classification: "public",
    },
    assets: [
      {
        ref: "body",
        media_type: "text",
        texts: [
          {
            text_type: "body",
            content: "今日は試験 次郎さんとお菓子を食べました。{{asset:photo-1}}",
          },
        ],
      },
      {
        ref: "photo-1",
        media_type: "image",
        sha256: "b".repeat(64),
        width: 1080,
        height: 1350,
        files: [{ variant: "original", provider: "gdrive", storage_key: "drive-file-1" }],
      },
      {
        ref: "photo-2",
        media_type: "image",
        sha256: "c".repeat(64),
        classification: "private",
        files: [{ variant: "original", provider: "gdrive", storage_key: "drive-file-2" }],
      },
    ],
    links: [
      {
        from: "post",
        to_type: "entity",
        to_id: d.person,
        role: "author",
        origin: "rule",
        confidence: 1,
      },
      {
        from: { asset: "body" },
        to_type: "entity",
        to_id: d.otherMember,
        role: "mentioned",
        origin: "rule",
        confidence: 0.9,
      },
      {
        from: { asset: "photo-1" },
        to_type: "entity",
        to_id: d.person,
        role: "appears",
        origin: "ai",
        confidence: 0.8,
      },
      // 人が確認して却下した提案（記録として残す）
      {
        from: { asset: "photo-2" },
        to_type: "entity",
        to_id: d.otherMember,
        role: "appears",
        origin: "ai",
        confidence: 0.3,
        evidence: { model: "face", score: 0.3 },
        accepted: false,
      },
    ],
    statements: [
      {
        subject_id: d.person,
        property: "favorite_food",
        value_text: "お菓子",
        stated_on: "2026-10-12",
        stated_on_precision: "day",
        speaker_type: "self",
        speaker_entity_id: d.person,
        evidence_asset: "body",
        excerpt_start: 0,
        excerpt_end: 20,
        origin: "ai",
        confidence: 0.7,
      },
    ],
  };
}

async function intake(
  c: Queryable,
  d: Seed,
  draft: unknown,
  { externalId = "9001", route = "discord" }: { externalId?: string; route?: string } = {},
) {
  return insert(c, "public.intake_items", {
    channel_id: d.freeChannel,
    external_id: externalId,
    captured_at: "2026-10-12T21:35:00+09:00",
    draft: JSON.stringify(draft),
    route,
  });
}

async function count(c: Queryable, sql: string, params: unknown[]): Promise<number> {
  const { rows } = await c.query<{ n: string }>(sql, params);
  return Number(rows[0]?.n);
}

describe("承認", () => {
  it("承認すると、下書きのとおりの件数が事実の層に入る", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, blogDraft(d));
      const reviewer = await insert(c, "auth.users", {
        id: "11111111-1111-4111-8111-111111111111",
      });

      const result = await approveIntakeIn(trx, id, { reviewerId: reviewer });

      expect(result.mode).toBe("created");
      expect(result.counts).toEqual({
        assets: 3,
        skippedAssets: 0,
        texts: 1,
        files: 2,
        links: 3,
        rejectedLinks: 1,
        statements: 1,
        rejectedStatements: 0,
      });
      const assetIds = Object.values(result.assetIds);
      // 返した件数と、実際に入った件数が一致する
      expect(
        await count(c, "select count(*) as n from public.posts where id = $1", [result.postId]),
      ).toBe(1);
      expect(
        await count(c, "select count(*) as n from public.assets where post_id = $1", [
          result.postId,
        ]),
      ).toBe(3);
      expect(
        await count(c, "select count(*) as n from public.asset_texts where asset_id = any($1)", [
          assetIds,
        ]),
      ).toBe(1);
      expect(
        await count(c, "select count(*) as n from public.asset_files where asset_id = any($1)", [
          assetIds,
        ]),
      ).toBe(2);
      expect(
        await count(
          c,
          `select count(*) as n from public.links
           where review_state = 'accepted' and (from_id = $1 or from_id = any($2))`,
          [result.postId, assetIds],
        ),
      ).toBe(3);
      expect(
        await count(
          c,
          "select count(*) as n from public.links where review_state = 'rejected' and from_id = any($1)",
          [assetIds],
        ),
      ).toBe(1);
      expect(
        await count(
          c,
          "select count(*) as n from public.statements where evidence_asset_id = any($1)",
          [assetIds],
        ),
      ).toBe(1);

      const { rows } = await c.query<{
        state: string;
        reviewed_by: string;
        reviewed_at: Date | null;
      }>("select state, reviewed_by, reviewed_at from public.intake_items where id = $1", [id]);
      expect(rows[0]).toMatchObject({ state: "approved", reviewed_by: reviewer });
      expect(rows[0]?.reviewed_at).not.toBeNull();
    }));

  it("素材は下書きの順に並び、公開区分は指定が無ければ投稿のものを引き継ぐ", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, blogDraft(d));
      const { postId } = await approveIntakeIn(trx, id);
      const { rows } = await c.query<{
        position: number;
        media_type: string;
        classification: string;
      }>(
        "select position, media_type, classification from public.assets where post_id = $1 order by position",
        [postId],
      );
      expect(rows).toEqual([
        { position: 1, media_type: "text", classification: "public" },
        { position: 2, media_type: "image", classification: "public" },
        { position: 3, media_type: "image", classification: "private" },
      ]);
    }));

  it("出どころ・確信度・根拠がそのまま残り、日付はずれない", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, blogDraft(d));
      const { assetIds } = await approveIntakeIn(trx, id);
      const { rows } = await c.query<{ origin: string; confidence: string; evidence: unknown }>(
        "select origin, confidence::text, evidence from public.links where review_state = 'rejected' and from_id = $1",
        [assetIds["photo-2"]],
      );
      expect(rows).toEqual([
        { origin: "ai", confidence: "0.300", evidence: { model: "face", score: 0.3 } },
      ]);
      const { rows: s } = await c.query<{ stated_on: string }>(
        "select stated_on::text from public.statements where evidence_asset_id = $1",
        [assetIds["body"]],
      );
      expect(s).toEqual([{ stated_on: "2026-10-12" }]);
    }));

  it("言及の根拠が下書きの ref で指す素材は、素材の ID にして残す（決定記録 0079）", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const draft = blogDraft(d);
      draft.links = [
        {
          from: "post",
          to_type: "entity",
          to_id: d.otherMember,
          role: "mentioned",
          origin: "rule",
          confidence: 0.9,
          evidence: {
            rule: "alias_match",
            matches: [{ asset: "body", text_type: "body", spans: [[3, 8]] }],
            excerpts: [
              { asset: "body", text_type: "body", start: 0, end: 10, text: "今日は試験 次郎さん" },
            ],
          },
        },
      ];
      const id = await intake(c, d, draft);
      const result = await approveIntakeIn(trx, id);
      const { rows } = await c.query<{ evidence: Record<string, unknown> }>(
        "select evidence from public.links where from_id = $1 and role = 'mentioned'",
        [result.postId],
      );
      expect(rows[0]!.evidence).toMatchObject({
        rule: "alias_match",
        matches: [{ asset: result.assetIds["body"], text_type: "body", spans: [[3, 8]] }],
        excerpts: [{ asset: result.assetIds["body"], start: 0, end: 10 }],
      });
    }));

  it("人が修正した下書きで承認でき、修正後の内容が下書きにも残る", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, blogDraft(d));
      const edited = blogDraft(d);
      edited.post.title = "お菓子の日（修正）";
      edited.links = (edited.links ?? []).slice(0, 1);
      const result = await approveIntakeIn(trx, id, { draft: edited });
      expect(result.counts.links).toBe(1);
      const { rows } = await c.query<{ title: string; draft_title: string }>(
        `select p.title, i.draft -> 'post' ->> 'title' as draft_title
         from public.posts p join public.intake_items i on i.id = $2 where p.id = $1`,
        [result.postId, id],
      );
      expect(rows).toEqual([{ title: "お菓子の日（修正）", draft_title: "お菓子の日（修正）" }]);
    }));

  it("承認している間は承認の順番を持ち、ほかの承認は終わるまで待つ", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, blogDraft(d));
      await approveIntakeIn(trx, id);
      // 別の接続からは、この承認のトランザクションが終わるまで順番を取れない
      const { rows } = await sql<{ got: boolean }>`
        select pg_try_advisory_xact_lock(${APPROVAL_LOCK}::bigint) as got
      `.execute(db);
      expect(rows[0]?.got).toBe(false);
    }));

  it("承認が終われば（取り消しても）、次の承認が順番を取れる", async () => {
    await withTrx(async (trx, c) => {
      const d = await seed(c);
      await approveIntakeIn(trx, await intake(c, d, blogDraft(d)));
    });
    const { rows } = await db.transaction().execute((t) =>
      sql<{
        got: boolean;
      }>`select pg_try_advisory_xact_lock(${APPROVAL_LOCK}::bigint) as got`.execute(t),
    );
    expect(rows[0]?.got).toBe(true);
  });

  it("同じ下書きは 2 度承認できない", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, blogDraft(d));
      await approveIntakeIn(trx, id);
      const e = await expectFailure(c, () => approveIntakeIn(trx, id));
      expect(e).toBeInstanceOf(IntakeError);
      expect((e as IntakeError).code).toBe("already_decided");
    }));

  it("下書きの形が正しくなければ、何も反映しない", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const broken = blogDraft(d);
      (broken.links ?? []).push({
        from: { asset: "missing" },
        to_type: "entity",
        to_id: d.person,
        role: "appears",
      });
      const id = await intake(c, d, broken);
      const e = await expectFailure(c, () => approveIntakeIn(trx, id));
      expect((e as IntakeError).code).toBe("invalid_draft");
      expect(
        await count(c, "select count(*) as n from public.posts where external_id = '9001'", []),
      ).toBe(0);
    }));

  it("人が付けた紐付けの確信度が 1 でなければ、形が正しくないとみなす", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const broken = blogDraft(d);
      (broken.links ?? []).push({
        from: "post",
        to_type: "entity",
        to_id: d.venue,
        role: "about",
        origin: "human",
        confidence: 0.5,
      });
      const id = await intake(c, d, broken);
      const e = await expectFailure(c, () => approveIntakeIn(trx, id));
      expect((e as IntakeError).code).toBe("invalid_draft");
    }));

  it("途中で失敗したら（存在しない人物への紐付けなど）、投稿も素材も残らない", async () => {
    // approveIntake 自身のトランザクションを確かめるため、ここだけは確定したデータで試し、最後に片付ける
    const suffix = randomUUID().slice(0, 8);
    const channel = await db
      .insertInto("channels")
      .values({ key: `sns:atomicity_${suffix}`, name: "試験", kind: "sns", item_unit: "post" })
      .returning("id")
      .executeTakeFirstOrThrow();
    const draft: DraftInput = {
      version: 1,
      post: { classification: "private" },
      assets: [{ ref: "photo", media_type: "image", sha256: "d".repeat(64) }],
      links: [
        {
          from: { asset: "photo" },
          to_type: "entity",
          to_id: "00000000-0000-4000-8000-000000000000",
          role: "appears",
        },
      ],
    };
    const intake = await db
      .insertInto("intake_items")
      .values({
        channel_id: channel.id,
        external_id: "1",
        route: "discord",
        captured_at: new Date(),
        draft: JSON.stringify(draft),
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    try {
      await expect(approveIntake(db, intake.id)).rejects.toMatchObject({ code: "23503" });
      const posts = await db
        .selectFrom("posts")
        .select("id")
        .where("channel_id", "=", channel.id)
        .execute();
      expect(posts).toEqual([]);
      const assets = await db
        .selectFrom("assets")
        .select("id")
        .where("sha256", "=", "d".repeat(64))
        .execute();
      expect(assets).toEqual([]);
      const state = await db
        .selectFrom("intake_items")
        .select("state")
        .where("id", "=", intake.id)
        .executeTakeFirstOrThrow();
      expect(state.state).toBe("pending");
    } finally {
      await db.deleteFrom("intake_items").where("id", "=", intake.id).execute();
      await db.deleteFrom("channels").where("id", "=", channel.id).execute();
    }
  });
});

describe("ファイルの無い、記録だけの投稿（決定記録 0099）", () => {
  it("題名・日付・URL と紐付けだけで承認でき、有料なら公開サイトには出ない", () =>
    withTrx(async (trx, c) => {
      const club = await insert(c, "public.entities", {
        type: "work",
        subtype: "fanclub",
        canonical_name: "架空のファンクラブ",
        classification: "public",
      });
      const event = await insert(c, "public.events", {
        kind: "episode",
        title: "架空の季節の企画",
        work_id: club,
        classification: "public",
      });
      const channel = await insert(c, "public.channels", {
        key: "fanclub:sample",
        name: "ファンクラブ（見本）",
        kind: "fanclub",
        owner_entity_id: club,
        availability: "paid",
        item_unit: "post",
        config: JSON.stringify({ chosen_images_only: true }),
        classification: "public",
      });
      const id = await insert(c, "public.intake_items", {
        channel_id: channel,
        external_id: "discord-1",
        captured_at: "2026-10-12T21:35:00+09:00",
        route: "discord",
        draft: JSON.stringify({
          version: 1,
          post: {
            title: "見本の日記",
            published_date: "2026-10-12",
            published_date_precision: "day",
            url: "https://club.example/diary/7",
            classification: "public",
          },
          assets: [],
          links: [
            {
              from: "post",
              to_type: "event",
              to_id: event,
              role: "about",
              origin: "human",
              accepted: true,
            },
          ],
        } satisfies DraftInput),
      });
      const { postId, counts } = await approveIntakeIn(trx, id);
      expect(counts).toMatchObject({ assets: 0, files: 0, links: 1 });
      expect(
        await count(c, "select count(*) as n from public_export.posts where id = $1", [postId]),
      ).toBe(0);
    }));
});

describe("有料・無料（情報源の既定と違うときだけ投稿に持つ）", () => {
  async function intakeOn(c: Queryable, channelId: string, draft: unknown, externalId: string) {
    return insert(c, "public.intake_items", {
      channel_id: channelId,
      external_id: externalId,
      captured_at: "2026-10-12T21:35:00+09:00",
      draft: JSON.stringify(draft),
      route: "discord",
    });
  }
  const withAvailability = (d: Seed, post: Partial<DraftInput["post"]>): DraftInput => {
    const draft = blogDraft(d);
    return { ...draft, post: { ...draft.post, ...post } };
  };
  async function availabilityOf(c: Queryable, postId: string) {
    const { rows } = await c.query<{ availability: string | null }>(
      "select availability from public.posts where id = $1",
      [postId],
    );
    return rows[0]?.availability;
  }
  const exported = async (c: Queryable, postId: string) =>
    count(c, "select count(*) as n from public_export.posts where id = $1", [postId]);

  it("情報源と同じ値は持たない。後から情報源を有料に直すと、書き出しから消える", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intakeOn(
        c,
        d.freeChannel,
        withAvailability(d, { availability: "free" }),
        "a1",
      );
      const { postId } = await approveIntakeIn(trx, id);
      expect(await availabilityOf(c, postId)).toBeNull();
      expect(await exported(c, postId)).toBe(1);

      await c.query("update public.channels set availability = 'paid' where id = $1", [
        d.freeChannel,
      ]);
      expect(await exported(c, postId)).toBe(0);
    }));

  it("有料・一部有料の情報源の下書きに、経路が無料を付けていても、人が選ばなければ情報源に従う", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intakeOn(
        c,
        d.mixedChannel,
        withAvailability(d, { availability: "free" }),
        "a2",
      );
      const { postId } = await approveIntakeIn(trx, id);
      expect(await availabilityOf(c, postId)).toBeNull();
      expect(await exported(c, postId)).toBe(0);
    }));

  it("承認の画面で人が無料を選んだときは、無料として持つ", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intakeOn(
        c,
        d.mixedChannel,
        withAvailability(d, { availability: "free", availability_confirmed: true }),
        "a3",
      );
      const { postId } = await approveIntakeIn(trx, id);
      expect(await availabilityOf(c, postId)).toBe("free");
    }));

  it("無料の情報源の投稿を有料にする（狭める）のは、経路の値のままでよい", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intakeOn(
        c,
        d.freeChannel,
        withAvailability(d, { availability: "paid" }),
        "a4",
      );
      const { postId } = await approveIntakeIn(trx, id);
      expect(await availabilityOf(c, postId)).toBe("paid");
      expect(await exported(c, postId)).toBe(0);
    }));
});

describe("別の経路からの補完", () => {
  /** 他のアーカイブから届いた、同じ投稿の下書き。写真 1 は同じもの、写真 3 は新しいもの */
  function archiveDraft(d: Seed): DraftInput {
    return {
      version: 1,
      post: { archived_url: "https://archive.example.com/9001", classification: "public" },
      assets: [
        {
          ref: "same-body",
          media_type: "text",
          texts: [
            {
              text_type: "body",
              content: "今日は試験 次郎さんとお菓子を食べました。{{asset:photo-1}}",
            },
          ],
        },
        { ref: "same-photo", media_type: "image", sha256: "b".repeat(64) },
        {
          ref: "new-photo",
          media_type: "image",
          sha256: "e".repeat(64),
          files: [{ variant: "original", provider: "gdrive", storage_key: "drive-file-3" }],
        },
      ],
      links: [
        // 既にある紐付けと同じもの（加えない）
        {
          from: "post",
          to_type: "entity",
          to_id: d.person,
          role: "author",
          origin: "import",
          confidence: 1,
        },
        // 新しい写真への紐付け
        {
          from: { asset: "new-photo" },
          to_type: "entity",
          to_id: d.person,
          role: "appears",
          origin: "import",
          confidence: 0.9,
        },
        // 同じ写真への新しい紐付けは、既にある素材につなぐ
        {
          from: { asset: "same-photo" },
          to_type: "event",
          to_id: d.publicEvent,
          role: "about",
          origin: "import",
          confidence: 0.6,
        },
      ],
      statements: [
        {
          subject_id: d.person,
          property: "favorite_food",
          value_text: "お菓子",
          stated_on: "2026-10-12",
          stated_on_precision: "day",
          speaker_type: "self",
          speaker_entity_id: d.person,
          evidence_asset: "same-body",
          origin: "import",
          confidence: 0.7,
        },
      ],
    };
  }

  it("同じ投稿が別の経路から届いたら、新しく作らずに足りないものだけを加える", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const first = await approveIntakeIn(trx, await intake(c, d, blogDraft(d)));
      const second = await approveIntakeIn(
        trx,
        await intake(c, d, archiveDraft(d), { route: "archive:other" }),
      );

      expect(second.mode).toBe("supplemented");
      expect(second.postId).toBe(first.postId);
      expect(second.counts).toMatchObject({
        assets: 1,
        skippedAssets: 2,
        files: 1,
        links: 2,
        statements: 0,
      });
      // 同じ素材は既にある素材を指す
      expect(second.assetIds["same-photo"]).toBe(first.assetIds["photo-1"]);
      expect(second.assetIds["same-body"]).toBe(first.assetIds["body"]);

      const { rows } = await c.query<{ position: number; sha256: string | null }>(
        "select position, sha256 from public.assets where post_id = $1 order by position",
        [first.postId],
      );
      // 新しい素材は末尾に並ぶ
      expect(rows.map((r) => r.position)).toEqual([1, 2, 3, 4]);
      expect(rows[3]?.sha256).toBe("e".repeat(64));
      expect(
        await count(c, "select count(*) as n from public.posts where external_id = '9001'", []),
      ).toBe(1);
    }));

  it("投稿の項目は、空いているところだけを埋め、既にある値は変えない", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const first = await approveIntakeIn(trx, await intake(c, d, blogDraft(d)));
      const archive = archiveDraft(d);
      archive.post.title = "別のタイトル";
      await approveIntakeIn(trx, await intake(c, d, archive, { route: "archive:other" }));
      const { rows } = await c.query<{ title: string; archived_url: string }>(
        "select title, archived_url from public.posts where id = $1",
        [first.postId],
      );
      expect(rows).toEqual([
        { title: "お菓子の日", archived_url: "https://archive.example.com/9001" },
      ]);
    }));

  it("前に却下した紐付け・言明と同じものを今回は採用したら、採用に戻し、取り消すと却下に戻す（Issue #132）", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const eventLink = (accepted: boolean) =>
        ({
          from: "post",
          to_type: "event",
          to_id: d.publicEvent,
          role: "about",
          origin: accepted ? "human" : "rule",
          confidence: accepted ? 1 : 0.5,
          accepted,
        }) as const;
      const blog = blogDraft(d);
      blog.links = [...(blog.links ?? []), eventLink(false)];
      blog.statements = (blog.statements ?? []).map((s) => ({ ...s, accepted: false }));
      await approveIntakeIn(trx, await intake(c, d, blog));
      const archive = archiveDraft(d);
      archive.links = [...(archive.links ?? []), eventLink(true)];
      const statement = blog.statements[0]!;
      archive.statements = [
        {
          ...statement,
          evidence_asset: "same-body",
          accepted: true,
          origin: "human",
          confidence: 1,
        },
      ];
      const second = await intake(c, d, archive, { route: "archive:other" });
      const result = await approveIntakeIn(trx, second);
      // 新しい紐付け 2 件と、採用に戻した 1 件。言明も採用に戻す
      expect(result.counts).toMatchObject({ links: 3, statements: 1 });
      const stateOf = async () => {
        const { rows } = await c.query<{ link: string; statement: string }>(
          `select
             (select review_state::text from public.links
               where from_type = 'post' and from_id = $1 and to_type = 'event' and to_id = $2 and role = 'about') as link,
             (select review_state::text from public.statements
               where subject_id = $3 and property = $4 and evidence_asset_id = $5) as statement`,
          [
            result.postId,
            d.publicEvent,
            statement.subject_id,
            statement.property,
            result.assetIds["same-body"],
          ],
        );
        return rows[0];
      };
      expect(await stateOf()).toEqual({ link: "accepted", statement: "accepted" });
      // 取り消すと、戻す前の判断（却下）に戻る
      await undoApprovalIn(trx, second);
      expect(await stateOf()).toEqual({ link: "rejected", statement: "rejected" });
    }));

  it("既にある採用は、別の経路で却下しても採用のまま（Issue #132）", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const link = {
        from: "post",
        to_type: "event",
        to_id: d.publicEvent,
        role: "about",
        origin: "human",
        confidence: 1,
      } as const;
      const blog = blogDraft(d);
      blog.links = [...(blog.links ?? []), { ...link, accepted: true }];
      const first = await approveIntakeIn(trx, await intake(c, d, blog));
      const archive = archiveDraft(d);
      archive.links = [
        ...(archive.links ?? []),
        { ...link, origin: "rule", confidence: 0.5, accepted: false },
      ];
      await approveIntakeIn(trx, await intake(c, d, archive, { route: "archive:other" }));
      const { rows } = await c.query<{ review_state: string }>(
        `select review_state::text from public.links
          where from_type = 'post' and from_id = $1 and to_type = 'event' and to_id = $2 and role = 'about'`,
        [first.postId, d.publicEvent],
      );
      expect(rows).toEqual([{ review_state: "accepted" }]);
    }));

  it("どの経路から届いたかは、下書きとして経路ごとに残る", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      await approveIntakeIn(trx, await intake(c, d, blogDraft(d)));
      await approveIntakeIn(trx, await intake(c, d, archiveDraft(d), { route: "archive:other" }));
      const { rows } = await c.query<{ route: string; state: string }>(
        "select route, state from public.intake_items where external_id = '9001' order by route",
      );
      expect(rows).toEqual([
        { route: "archive:other", state: "approved" },
        { route: "discord", state: "approved" },
      ]);
    }));
});

describe("同じファイルの再掲載", () => {
  /** 別の投稿（お知らせなど）に、同じ画像が載っている下書き。架空のデータ */
  function repostDraft(sha: string, extra = 0): DraftInput {
    return {
      version: 1,
      post: { title: "試験のお知らせ", classification: "public" },
      assets: [
        { ref: "image-1", media_type: "image", sha256: sha },
        ...Array.from({ length: extra }, (_, i) => ({
          ref: `image-${i + 2}`,
          media_type: "image" as const,
          sha256: sha,
        })),
      ],
    };
  }

  it("同じファイルが別の投稿で保存済みなら、記録だけの素材にして再掲載のまとまりに束ねる", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const first = await approveIntakeIn(trx, await intake(c, d, blogDraft(d)));
      const photo = first.assetIds["photo-1"]!;
      const second = await approveIntakeIn(
        trx,
        await intake(c, d, repostDraft("b".repeat(64)), { externalId: "9002" }),
      );
      const shared = second.assetIds["image-1"]!;
      const { rows } = await c.query<{
        id: string;
        file_policy: string;
        content_group_id: string | null;
      }>("select id, file_policy, content_group_id from public.assets where id = any($1)", [
        [photo, shared],
      ]);
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(photo)?.file_policy).toBe("stored");
      expect(byId.get(shared)?.file_policy).toBe("reference_only");
      const group = byId.get(photo)?.content_group_id;
      expect(group).toBeTruthy();
      expect(byId.get(shared)?.content_group_id).toBe(group);
      const { rows: groups } = await c.query<{ kind: string; representative_asset_id: string }>(
        "select kind, representative_asset_id from public.content_groups where id = $1",
        [group],
      );
      expect(groups[0]).toEqual({ kind: "repost", representative_asset_id: photo });

      // 3 本目も同じまとまりに入る。同じ下書きの中に同じ画像が 2 つあっても承認できる
      const third = await approveIntakeIn(
        trx,
        await intake(c, d, repostDraft("b".repeat(64), 1), { externalId: "9003" }),
      );
      expect(
        await count(
          c,
          "select count(*) as n from public.assets where content_group_id = $1 and file_policy = 'reference_only'",
          [group],
        ),
      ).toBe(3);
      expect(Object.keys(third.assetIds)).toEqual(["image-1", "image-2"]);
    }));

  it("同じ下書きの中で同じ画像が 2 回出てきたら、2 つ目を記録だけにする", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const result = await approveIntakeIn(trx, await intake(c, d, repostDraft("f".repeat(64), 1)));
      const { rows } = await c.query<{ file_policy: string }>(
        "select file_policy from public.assets where id = any($1) order by position",
        [[result.assetIds["image-1"], result.assetIds["image-2"]]],
      );
      expect(rows.map((r) => r.file_policy)).toEqual(["stored", "reference_only"]);
    }));
});

describe("却下・保留", () => {
  it("却下すると、事実の層には何も入らず、却下の記録が残る", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, blogDraft(d));
      await rejectIntakeIn(trx, id, { note: "対象外" });
      const { rows } = await c.query<{ state: string; review_note: string }>(
        "select state, review_note from public.intake_items where id = $1",
        [id],
      );
      expect(rows).toEqual([{ state: "rejected", review_note: "対象外" }]);
      expect(
        await count(c, "select count(*) as n from public.posts where external_id = '9001'", []),
      ).toBe(0);
      const e = await expectFailure(c, () => approveIntakeIn(trx, id));
      expect((e as IntakeError).code).toBe("already_decided");
    }));

  it("保留した下書きは、後から承認できる", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, blogDraft(d));
      await holdIntakeIn(trx, id, { note: "出典を確認中" });
      const result = await approveIntakeIn(trx, id);
      expect(result.counts.assets).toBe(3);
    }));

  it("存在しない下書きは承認できない", () =>
    withTrx(async (trx, c) => {
      const e = await expectFailure(c, () =>
        approveIntakeIn(trx, "00000000-0000-4000-8000-000000000000"),
      );
      expect((e as IntakeError).code).toBe("not_found");
    }));
});

describe("複数ページのコンテンツ", () => {
  it("ページ番号つきのスキャンを、号の中の記事に紐付けて承認できる", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const issue = await insert(c, "public.events", {
        kind: "publication",
        title: "架空雑誌 2026 年 11 月号",
        starts_on: "2026-09-28",
        date_precision: "day",
      });
      const gravure = await insert(c, "public.event_items", {
        event_id: issue,
        position: 1,
        item_type: "page",
        title: "グラビア",
        attributes: JSON.stringify({ page_from: 12, page_to: 19 }),
      });
      const draft: DraftInput = {
        version: 1,
        post: {
          published_date: "2026-09-28",
          published_date_precision: "day",
          classification: "public",
        },
        assets: [
          { ref: "cover", media_type: "image", attributes: { page_label: "表紙" } },
          { ref: "p12-13", media_type: "image", attributes: { page_from: 12, page_to: 13 } },
          { ref: "p14", media_type: "image", attributes: { page_from: 14, page_to: 14 } },
        ],
        links: [
          { from: { asset: "p12-13" }, to_type: "event_item", to_id: gravure, role: "part_of" },
          { from: { asset: "p14" }, to_type: "event_item", to_id: gravure, role: "part_of" },
          { from: "post", to_type: "event", to_id: issue, role: "about" },
        ],
      };
      const { postId, counts } = await approveIntakeIn(trx, await intake(c, d, draft));
      expect(counts).toMatchObject({ assets: 3, links: 3 });
      const { rows } = await c.query<{ position: number; attributes: unknown }>(
        "select position, attributes from public.assets where post_id = $1 order by position",
        [postId],
      );
      expect(rows).toEqual([
        { position: 1, attributes: { page_label: "表紙" } },
        { position: 2, attributes: { page_from: 12, page_to: 13 } },
        { position: 3, attributes: { page_from: 14, page_to: 14 } },
      ]);
    }));

  it("ページ番号の形が正しくなければ、下書きの形の誤りとして断る", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const draft: DraftInput = {
        version: 1,
        post: { classification: "public" },
        assets: [{ ref: "p", media_type: "image", attributes: { page_from: 13, page_to: 12 } }],
      };
      const id = await intake(c, d, draft, { externalId: "9300" });
      const err = await expectFailure(c, () => approveIntakeIn(trx, id));
      expect((err as IntakeError).code).toBe("invalid_draft");
    }));
});

describe("見た目が同じ画像（設計書 決定記録 0069）", () => {
  // 見た目のハッシュ。NEAR は BASE と 2 ビット違い、FAR は大きく違う
  const BASE = "0f0f0f0f0f0f0f0f";
  const NEAR = "0f0f0f0f0f0f0f0c";
  const FAR = "f0f0f0f0f0f0f0f0";

  function imageDraft(
    sha: string,
    phash: string,
    extra: Partial<NonNullable<DraftInput["assets"]>[number]> = {},
  ): DraftInput {
    return {
      version: 1,
      post: { title: "試験の画像", classification: "public" },
      assets: [
        {
          ref: "image-1",
          media_type: "image",
          sha256: sha,
          phash,
          width: 800,
          height: 600,
          ...extra,
        },
      ],
    };
  }

  async function stored(trx: Parameters<typeof approveIntakeIn>[0], c: Queryable, d: Seed) {
    const first = await approveIntakeIn(
      trx,
      await intake(c, d, imageDraft("1".repeat(64), BASE), { externalId: "s-1" }),
    );
    return first.assetIds["image-1"]!;
  }

  async function pairs(c: Queryable) {
    const { rows } = await c.query<{ state: string; left_id: string; right_id: string }>(
      "select state, left_id, right_id from public.merge_candidates where kind = 'asset' order by created_at",
    );
    return rows;
  }

  it("似た画像を選ばずに承認すると、原本を保存し、組を重複の疑いに入れる。似ていない画像は入れない", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const base = await stored(trx, c, d);
      const near = await approveIntakeIn(
        trx,
        await intake(c, d, imageDraft("2".repeat(64), NEAR), { externalId: "s-2" }),
      );
      await approveIntakeIn(
        trx,
        await intake(c, d, imageDraft("3".repeat(64), FAR), { externalId: "s-3" }),
      );
      const found = await pairs(c);
      expect(found).toHaveLength(1);
      expect(found[0]!.state).toBe("pending");
      expect([found[0]!.left_id, found[0]!.right_id].sort()).toEqual(
        [base, near.assetIds["image-1"]!].sort(),
      );
    }));

  it("「同じ画像」で、取り込む方が大きくなければ記録だけにして、既にある画像のまとまりに入れる", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const base = await stored(trx, c, d);
      const result = await approveIntakeIn(
        trx,
        await intake(
          c,
          d,
          imageDraft("4".repeat(64), NEAR, { same_as: base, width: 400, height: 300 }),
          {
            externalId: "s-4",
          },
        ),
      );
      const id = result.assetIds["image-1"]!;
      const { rows } = await c.query<{ id: string; file_policy: string; content_group_id: string }>(
        "select id, file_policy, content_group_id from public.assets where id = any($1)",
        [[base, id]],
      );
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(id)!.file_policy).toBe("reference_only");
      expect(byId.get(id)!.content_group_id).toBe(byId.get(base)!.content_group_id);
      expect((await pairs(c)).map((p) => p.state)).toEqual(["merged"]);
    }));

  it("「同じ画像」で、取り込む方が大きければ原本を保存し、組を「同じ」で残す", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const base = await stored(trx, c, d);
      const result = await approveIntakeIn(
        trx,
        await intake(
          c,
          d,
          imageDraft("5".repeat(64), NEAR, { same_as: base, width: 1600, height: 1200 }),
          { externalId: "s-5" },
        ),
      );
      const { rows } = await c.query<{ file_policy: string }>(
        "select file_policy from public.assets where id = $1",
        [result.assetIds["image-1"]],
      );
      expect(rows[0]!.file_policy).toBe("stored");
      expect((await pairs(c)).map((p) => p.state)).toEqual(["merged"]);
    }));

  it("「別の画像」は組を「別物」で残し、重複の疑いに入れない", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const base = await stored(trx, c, d);
      await approveIntakeIn(
        trx,
        await intake(c, d, imageDraft("6".repeat(64), NEAR, { distinct_from: [base] }), {
          externalId: "s-6",
        }),
      );
      expect((await pairs(c)).map((p) => p.state)).toEqual(["distinct"]);
    }));

  it("「同じ画像」に選んだ素材が保存済みの画像でなければ断る", () =>
    withTrx(async (trx, c) => {
      const d = await seed(c);
      const id = await intake(c, d, imageDraft("7".repeat(64), NEAR, { same_as: randomUUID() }), {
        externalId: "s-7",
      });
      const e = await expectFailure(c, () => approveIntakeIn(trx, id));
      expect(e instanceof IntakeError && e.code).toBe("invalid_draft");
    }));
});
