// 閲覧サイトが読み書きするデータの窓口
//
// 本番はデータベース（読み取り）と API（承認などの書き込み）、デモ版は手元の架空のデータを使う。
// 画面はこの窓口だけを使い、どちらで動いているかを意識しない。

import type { AccountService } from "@aletheia/intake/accounts";
import type { DraftInput } from "@aletheia/intake/draft";
import type { EpisodeRow } from "./regular.ts";

export type Classification = "public" | "private";
export type IntakeState = "triage" | "pending" | "on_hold" | "approved" | "rejected";

/** 言及なしにした直近の記事（戻せる間。設計書 決定記録 0031） */
export interface DiscardedItem {
  id: string;
  channelName: string;
  title: string | null;
  url: string | null;
  discardedAt: string | null;
  discardedByName: string | null;
}
export type Decision = "approve" | "reject" | "hold";

/** 承認待ちなどの一覧の 1 行 */
/**
 * 承認の一覧の並べ方。default は、承認待ち・保留は取り込んだ古い順、承認済み・却下は判断の新しい順。
 * captured_* は取り込んだ日時、published_* は投稿の日時（分からないものは最後）
 */
export type IntakeSort =
  "default" | "captured_desc" | "captured_asc" | "published_desc" | "published_asc";

export interface IntakeSummary {
  id: string;
  channelKey: string;
  channelName: string;
  /** 情報源の種類（channels.kind。ブログ・トークなど。決定記録 0068）。分からなければ null */
  channelKind: string | null;
  externalId: string;
  route: string;
  capturedAt: string;
  /** 投稿の日時・日付（下書きに書いてあるもの） */
  publishedAt: string | null;
  publishedDate: string | null;
  state: IntakeState;
  title: string | null;
  classification: Classification | null;
  availability: string | null;
  assetCount: number;
  /** 確信度の低い提案・足りない項目の数（カードの ⚠ と同じ） */
  warningCount: number;
  /** 確かめることの短い名前（日付・人物・提案 2 件） */
  reviewReasons: string[];
  /** 写っている人を確かめていない画像の数（決定記録 0081・0084） */
  untaggedImages: number;
  /** 本人が写っている画像だけを残すもの（振り分けで残したもの・情報源の設定があるもの。決定記録 0084） */
  chosenImagesOnly: boolean;
  /** 出典元のアカウントを必ず確かめる情報源なら、そのサービス（決定記録 0102） */
  askAccount: AccountService | null;
  /** 承認・却下・保留した日時と人（履歴） */
  reviewedAt: string | null;
  reviewedByName: string | null;
}

/** 似た画像として見せる、保存済みの画像の素材と、それが載っている投稿（決定記録 0069） */
export interface SimilarAsset {
  assetId: string;
  width: number | null;
  height: number | null;
  postId: string | null;
  postTitle: string | null;
  publishedAt: string | null;
  channelName: string | null;
  channelKind: string | null;
}

/** 下書きの画像 1 枚と、見た目が似た保存済みの画像（近い順。distance は違うビットの数） */
export interface ImageSimilarity {
  ref: string;
  matches: (SimilarAsset & { distance: number })[];
}

/** 似た画像の「重複の疑い」の組 */
export interface DuplicatePair {
  id: string;
  distance: number | null;
  left: SimilarAsset;
  right: SimilarAsset;
}

/** 顔認識の候補の人（類似度の高い順。人物に引き当たらない名前は entityId が null。決定記録 0085） */
export interface FaceCandidate {
  entityId: string | null;
  label: string;
  score: number;
}

/** 確かめていない顔 1 つ（決定記録 0087） */
export interface FaceReviewItem {
  id: string;
  model: string;
  /** 顔の枠（元の画像の画素。左・上・右・下） */
  bbox: [number, number, number, number];
  /** 元の画像の大きさ（分からなければ null） */
  width: number | null;
  height: number | null;
  candidates: FaceCandidate[];
  /** 同じ中身の保存済みの素材 */
  assets: { assetId: string; postId: string | null; postTitle: string | null }[];
  /** その画像に既に付いている「写っている人」の人物の ID */
  tagged: string[];
  /** 先に出している理由（決定記録 0100）。無ければ空 */
  reasons: FaceReviewReason[];
}

/** close: 1 位と 2 位が近く取り違えやすい  few: お手本（参照）が少ない人  random: 無作為に選んだ */
export type FaceReviewReason = "close" | "few" | "random";

/** 判定済みの顔（決定記録 0087） */
export interface FaceDecidedItem extends FaceReviewItem {
  state: "accepted" | "rejected";
  /** 決めた人（「違う」なら null） */
  chosen: { entityId: string; name: string } | null;
  reviewedAt: string | null;
  /** 決めた人の表示名（鍵で決めたものなどは null） */
  reviewedByName: string | null;
}

export interface FaceDecision {
  id: string;
  decision: "accept" | "reject";
  /** accept のとき選んだ人（省けば候補の 1 位） */
  entityId?: string;
}

/** 答え合わせで比べる 3 つ。公式の写真だけ・試す前のお手本・試したお手本 */
export type FaceStage = "official" | "current" | "candidate";

/** 確かめた顔からお手本（参照）を育てるのを、1 回試した結果（決定記録 0100） */
export interface FaceLearningRun {
  id: string;
  triedAt: string;
  /** 試したお手本に切り替えたか */
  adopted: boolean;
  /** 試した時点の、確かめた顔の数と、次に試すまでに要る数 */
  judged: number;
  nextAfter: number;
  /** 答え合わせに使った、確かめた顔の数（3 つとも同じ顔で比べる） */
  holdoutFaces: number;
  /** 見落としを測るのに使った、人が付けた「写っている人」の数（測っていなければ 0） */
  taggedPeople: number;
  /** found は、写っていると分かっている人を候補に出せた数 */
  results: Record<FaceStage, { hits: number; wrong: number; missed: number; found: number }>;
  people: {
    label: string;
    /** 今使っているお手本と、「その人ではない顔」の見本の枚数 */
    references: number;
    negatives: number;
    /** 答え合わせの中の、その人の顔の数 */
    faces: number;
    hits: Record<FaceStage, number>;
    wrong: Record<FaceStage, number>;
    /** 人が付けた「写っている人」の数と、そのうち候補に出せた数 */
    tagged: number;
    found: Record<FaceStage, number>;
  }[];
}

/** 人ごとの確かめた結果（候補の 1 位として出た顔の数え方）と、取り違えた組 */
export interface FaceStats {
  people: {
    entityId: string;
    name: string;
    pending: number;
    accepted: number;
    rejected: number;
    /** 別の人に直した */
    replaced: number;
  }[];
  confusions: {
    top: { entityId: string; name: string };
    chosen: { entityId: string; name: string };
    count: number;
  }[];
}

// ---------------------------------------------------------------------------
// 動画の出番と切り抜き（設計書 決定記録 0096・0097）。時刻は動画の始まりからのミリ秒
// ---------------------------------------------------------------------------

/** 一覧のどこに出すか: これから・済み・切り抜き対象外・調べ待ち */
export type VideoView = "todo" | "finished" | "excluded" | "waiting";

export interface VideoSummary {
  /** ファイルの中身の SHA-256（動画を指す） */
  sha256: string;
  assetId: string;
  postId: string | null;
  title: string | null;
  publishedOn: string | null;
  channelName: string | null;
  durationMs: number | null;
  view: VideoView;
  /** 夜の処理で調べた結果（まだなら null） */
  scan: { state: "done" | "failed"; error: string | null; scannedAt: string } | null;
  /** 本人の出番の数と、まだ決めていない数、映っていた長さ */
  appearances: number;
  pending: number;
  presenceMs: number;
  clips: number;
  /** 対象外の理由: 人が決めた・短いので規則で */
  excludedBy: "human" | "rule" | null;
  reviewedAt: string | null;
  reviewedByName: string | null;
}

export interface VideoList {
  counts: Record<VideoView | "clips", number>;
  lastScannedAt: string | null;
  /** これより短い動画は、規則で対象外になる */
  shortVideoMs: number;
  items: VideoSummary[];
}

/** 場面（カットからカットまで。長いカットは途中で分けてある） */
export interface VideoScene {
  startMs: number;
  endMs: number;
  /** 映っている人の候補の名前 */
  people: string[];
}

/** 場面の小さい画像を、時刻の順に左上から並べた画像 */
export interface SceneSheet {
  columns: number;
  count: number;
  tileWidth: number;
  tileHeight: number;
}

/** 出番: 本人が続けて映っている区間 */
export interface VideoAppearance {
  id: string;
  label: string;
  startMs: number;
  endMs: number;
  presenceMs: number;
  score: number;
  closeup: boolean;
  /** pending まだ・kept 残した・dismissed 見送った・rejected 本人ではない */
  state: "pending" | "kept" | "dismissed" | "rejected";
  reviewedAt: string | null;
  reviewedByName: string | null;
}

/** 切り抜き: 残すと決めた範囲 */
export interface VideoClip {
  id: string;
  /** 元になった出番（自分で範囲を選んだものは null） */
  appearanceId: string | null;
  startMs: number;
  endMs: number;
  memo: string | null;
  createdAt: string;
  createdByName: string | null;
}

export interface VideoDetail extends VideoSummary {
  people: { label: string; presenceMs: number }[];
  scenes: VideoScene[];
  chapters: { startMs: number; endMs: number }[];
  sheets: SceneSheet[];
  /** 場面の画像の版（調べ直すと変わる） */
  sheetsVersion: string | null;
  appearanceList: VideoAppearance[];
  clipList: VideoClip[];
  /** 次に決める動画 */
  nextTodo: string | null;
}

/** 残した切り抜きの一覧の 1 件 */
export interface VideoClipCard extends VideoClip {
  sha256: string;
  assetId: string | null;
  postId: string | null;
  title: string | null;
  publishedOn: string | null;
  channelName: string | null;
  /** 場面の小さい画像の中の場所（無ければ null） */
  tile: (SceneSheet & { sheet: number; index: number }) | null;
  sheetsVersion: string | null;
}

/** 出番の決め方。appearanceId を省いた keep は、自分で選んだ範囲 */
export type VideoDecision =
  | {
      action: "keep";
      appearanceId?: string;
      startMs: number;
      endMs: number;
      memo?: string;
      /** 同じ出番から、続けてもう 1 本残す */
      more?: boolean;
    }
  | { action: "dismiss" | "reject"; appearanceId: string };

/** 情報源の種類ごとの下書きの件数 */
export interface IntakeKindCount {
  kind: string;
  count: number;
}

export interface IntakeIssue {
  path: (string | number)[];
  message: string;
}

/** 下書きの素材 1 つ分の、読めたファイル */
export interface IntakeFile {
  /** 下書きの素材の ref */
  ref: string;
  /** 画像の表示用の URL */
  previewUrl?: string;
  /** 保存した Web ページの HTML */
  html?: string;
}

export interface IntakeDetail extends IntakeSummary {
  draft: DraftInput;
  draftValid: boolean;
  issues: IntakeIssue[];
  reviewNote: string | null;
  /** 素材（下書きの ref）ごとの、取り込んだファイルの表示用の URL */
  previews: Record<string, string>;
  /** 素材（下書きの ref）ごとの、保存した Web ページの HTML */
  pageHtml: Record<string, string>;
  /**
   * 動画（下書きの ref）ごとの、保存先で再生する URL（仮置きのファイル。Drive は権限のある人だけが開ける）。
   * 保存先で再生できないとき（手元の保存先など）は無い（決定記録 0057）
   */
  playUrls?: Record<string, string>;
  /** 情報源の有料・無料の既定（無料の情報源なら、承認の画面で公開区分を選ばせない） */
  channelAvailability: string | null;
  /** 情報源の持ち主（発信者）の人物。トークは、書いた人をこの人に固定する（決定記録 0068） */
  channelOwnerId: string | null;
  /**
   * 写っている人を付けた画像・動画だけを素材にするか（振り分けで残したもの・情報源の設定があるもの。設計書 決定記録 0037・0040・0057）。
   * 付けていない画像・動画は、承認しても保存しない
   */
  chosenImagesOnly: boolean;
  /** 承認を取り消せるか（直近に承認した 10 件で、足したものの記録があるもの。決定記録 0075） */
  undoable: boolean;
  /** 承認で素材にしなかった画像のうち、まだ下書きに戻していないものの数（承認待ち・保留。決定記録 0089） */
  droppedImages: number;
}

/** 持ち主が登録されているアカウント（entities.attributes.accounts。決定記録 0078・0102） */
export interface PostedAccount {
  /** アカウント（小文字。先頭の @ は付けない） */
  account: string;
  ownerId: string;
  ownerName: string;
  /** 持ち主の種類（entities.type。選ぶ欄でまとめて並べる） */
  ownerType: string;
}

/** 下書きが指している人物・出来事などの表示名 */
export interface RefLabel {
  id: string;
  type: "entity" | "event" | "event_item" | "term";
  label: string;
}

export interface SearchHit {
  assetId: string;
  postId: string | null;
  postTitle: string | null;
  channelName: string;
  /** 情報源の種類（blog など） */
  channelKind?: string | null;
  date: string | null;
  /** 日付だけのときの精度（年だけ・月まで） */
  datePrecision?: string | null;
  textType: string;
  /** 一致した部分を <span class="keyword"> で囲んだ HTML（データベースが作る） */
  snippetHtml: string;
}

/** 本文などの検索の並べ方（Issue #220）。既定は当てはまる順 */
export type TextSearchSort = "score" | "newest" | "oldest";

/** 本文などの検索の絞り込み（Issue #220） */
export interface TextSearchOptions {
  /** 書いた人（投稿から人物への author の紐付け） */
  authorId?: string;
  /** 情報源の種類（blog など） */
  channelKind?: string;
  /** 投稿の日付（JST）の範囲。両端を含む（YYYY-MM-DD） */
  from?: string;
  to?: string;
  sort?: TextSearchSort;
}

/** 名前が当てはまる出来事 */
export interface EventNameHit {
  id: string;
  title: string;
  /** まとまりの題名（日程のとき） */
  parentTitle: string | null;
  startsOn: string | null;
  endsOn: string | null;
  datePrecision: string | null;
}

/** 名前が当てはまるもの（検索の画面の上に出す。種類ごとに数件と、全部の数。Issue #220） */
export interface NameHits {
  events: { items: EventNameHit[]; total: number };
  people: { items: RefLabel[]; total: number };
  works: { items: RefLabel[]; total: number };
  songs: { items: RefLabel[]; total: number };
}

/** 題名が当てはまる投稿 */
export interface PostTitleHit {
  postId: string;
  title: string;
  channelName: string;
  date: string | null;
}

/** 画像を渡して探したときの、見た目が似た保存済みの画像（Issue #226） */
export interface ImageLookupMatch {
  assetId: string;
  /** 違うビットの数（0 が同じ見た目。似た画像の判定と同じく 10 まで） */
  distance: number;
  postId: string | null;
  postTitle: string | null;
  channelName: string | null;
  publishedAt: string | null;
  publishedDate: string | null;
  /** 画像か投稿が紐付いている出来事 */
  events: { id: string; title: string; parentTitle: string | null; startsOn: string | null }[];
}

export interface AssetView {
  id: string;
  position: number | null;
  mediaType: string;
  title: string | null;
  description: string | null;
  classification: Classification;
  attributes: Record<string, unknown>;
  texts: { textType: string; content: string }[];
  /** 画像などの表示用の URL（無ければ表示しない） */
  previewUrl: string | null;
  /** 原本を開く URL（保存先で開く） */
  openUrl: string | null;
  /** 原本のファイルを保存済みか */
  stored: boolean;
  /** 原本を保存するはずなのに、まだ保存できていない（承認の後の保存に失敗した。やり直せる） */
  missingOriginal: boolean;
  byteSize: number | null;
  /** 保存した Web ページの HTML をこの画面で見せるときの中身（デモ版のみ。本番は保存先で開く） */
  inlineHtml: string | null;
}

/** 承認の結果。filesFailed は、承認の後に保存できなかったファイルの数（投稿の画面からやり直せる） */
export interface ApproveOutcome {
  postId?: string;
  filesFailed?: number;
}

/** アセットの一覧の 1 枚 */
export interface AssetCard {
  id: string;
  postId: string | null;
  postTitle: string | null;
  channelName: string;
  /** 投稿の日時（または日付） */
  publishedAt: string | null;
  publishedDate: string | null;
  /** 日付の精度（年だけ・月まで） */
  publishedDatePrecision?: string | null;
  mediaType: string;
  title: string | null;
  /**
   * 一覧に出す画像の URL。保存した画像を読める版（assetThumbnail があるもの）では、保存した画像を読めなかったときの
   * 代わり（元のページの画像）。無ければ出さない
   */
  imageUrl: string | null;
  /** 保存した原本を開く URL */
  openUrl: string | null;
  /** 元のページの URL（投稿の URL） */
  pageUrl: string | null;
  /** 保存した原本の大きさ（バイト） */
  byteSize: number | null;
  /** 保存した（承認した）日時 */
  savedAt: string | null;
  /** 動画の表紙の画像（variant = preview）があるか。あれば一覧に縮めた画像を出す */
  hasPoster: boolean;
  /** 動画・音声の長さ（ミリ秒） */
  durationMs: number | null;
}

/** 素材の一覧の並べ方（Issue #221）。既定は投稿の新しい順 */
export type AssetSort = "published_desc" | "published_asc" | "saved_desc";

export interface AssetFilter {
  /** 種類（image など）。all ですべて（本文を除く）。既定は image */
  mediaType?: string;
  channelId?: string;
  /** 写っている人（appears で紐付いた人物） */
  personId?: string;
  /** 撮影した人（photographer で紐付いた人物。決定記録 0064・0089） */
  photographerId?: string;
  /** 連載・企画（series で紐付いたシリーズ。決定記録 0064） */
  seriesId?: string;
  /** 出来事（日程を持つまとまりは、その日程に紐付いたものも含める） */
  eventId?: string;
  /** 投稿の日付（JST）の年・月。月は年と一緒に使う */
  year?: number;
  month?: number;
  sort?: AssetSort;
}

/** 素材の一覧の絞り込みの選択肢（その種類の素材があるものだけ） */
export interface AssetOptions {
  photographers: RefLabel[];
  /** 素材のある年（新しい順）と、その年の月（年だけの日付の素材は月に数えない） */
  years: { year: number; months: number[] }[];
}

export interface PostView {
  id: string;
  title: string | null;
  channelName: string;
  publishedAt: string | null;
  publishedDate: string | null;
  publishedDatePrecision: string | null;
  url: string | null;
  archivedUrl: string | null;
  /** 取り込んだ（ページを保存した）日時 */
  capturedAt: string | null;
  availability: string | null;
  classification: Classification;
  assets: AssetView[];
  /**
   * 投稿と素材の紐付け（承認済み）。entityType・entitySubtype は相手が人物・作品などのときの種類で、
   * 紐付けから相手の画面を開くのに使う（無い情報源もある）
   */
  links: {
    role: string;
    target: RefLabel;
    entityType?: string | null;
    entitySubtype?: string | null;
  }[];
}

/** 取り込んだ投稿を直すときの中身（承認の画面と同じ下書きの形。素材の ref は素材の ID。決定記録 0076） */
export interface PostEdit {
  draft: DraftInput;
  /** 開いたときの中身の指紋（保存するときに、ほかで変わっていないか確かめる） */
  basedOn: string;
  channelName: string;
  channelKind: string | null;
  channelAvailability: string | null;
  channelOwnerId: string | null;
}

/** 作業した種類: 人・AI・仕組み（Bot・収集の処理）（決定記録 0101） */
export type WorkerKind = "human" | "ai" | "system";

export interface WorkLogItem {
  id: number;
  workedAt: string;
  kind: WorkerKind;
  /** AI の作業なら、頼んだ人 */
  userName: string | null;
  /** AI の名前 */
  agent: string | null;
  action: string;
  label: string;
  targetType: "event" | "post" | "intake" | "entity" | null;
  targetId: string | null;
  targetLabel: string | null;
  itemCount: number;
}

export interface WorkLogWorker {
  kind: WorkerKind;
  userId: string | null;
  userName: string | null;
  agent: string | null;
  total: number;
  week: number;
  lastAt: string;
}

export interface WorkLog {
  items: WorkLogItem[];
  /** 続きがあれば、次に before に渡す番号 */
  next: number | null;
  workers: WorkLogWorker[];
}

export interface WorkChange {
  table: string;
  operation: "UPDATE" | "DELETE";
  fields: { column: string; from: string | null; to: string | null }[];
}

export interface Viewer {
  name: string;
  /** 閲覧サイトの利用者として登録されているか（登録が無ければ何も見えない） */
  isMember: boolean;
  /** 運営者か（利用者管理・言及の印の付け直し） */
  isAdmin: boolean;
  /** 作業者か運営者か（承認・振り分け・出来事を作る・直す）。閲覧者は見るだけ（決定記録 0032） */
  canWork: boolean;
  /** 登録が無い人に、運営者へ伝える ID として見せる */
  discordUserId: string | null;
}

/** 閲覧サイトの役割: 運営者・作業者・閲覧者（設計書 決定記録 0032） */
export type Role = "admin" | "worker" | "viewer";
/** 招待の状態: 未使用・使用済み・取り消し・期限切れ */
export type InviteState = "open" | "used" | "revoked" | "expired";

/** 招待の一覧の 1 行（リンクの中の値は含まない） */
export interface InviteView {
  id: string;
  note: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  usedBy: string | null;
  usedByName: string | null;
  state: InviteState;
}

/** 作った直後の招待。リンクの中の値は、このときだけ分かる */
export interface CreatedInvite {
  id: string;
  token: string;
  expiresAt: string;
}

export interface MemberView {
  discordUserId: string;
  role: Role;
  displayName: string | null;
  createdAt: string;
}

/** 振り分けの画像 1 枚。appears は「本人が写っている」を選んだか */
export interface TriageImage {
  ref: string;
  previewUrl: string | null;
  appears: boolean;
}

/** 本文の抜粋。marks は抜粋の中で別名が一致した位置 */
export interface TriageSnippet {
  text: string;
  marks: [number, number][];
  /** 同じ抜粋が記事の中に何か所あるか（2 以上のときだけ。決定記録 0080） */
  repeat?: number;
  /** 本人の名前と同じ文に、欠席・休演などの言葉がある（決定記録 0080） */
  absence?: boolean;
}

/** 振り分け待ちの記事 1 本（設計書 決定記録 0021） */
export interface TriageItem {
  id: string;
  /** 探す言葉のうち、題名か本文に含むものの数（探していなければ 0） */
  queryHits: number;
  channelName: string;
  capturedAt: string;
  title: string | null;
  publishedAt: string | null;
  url: string | null;
  /** 本文で見つかった別名の数 */
  mentionCount: number;
  aliases: string[];
  /** 対象（本人・期）ごとの言及。level は本人（蓄積対象の人物）へのものか、期などへのものか */
  mentions: { name: string; count: number; aliases: string[]; level: "subject" | "group" }[];
  /** 本人への言及の数 */
  subjectMentions: number;
  /** 期などへの言及の数 */
  groupMentions: number;
  /** 本文に名前が出ている、ほかのメンバー（タグ付けの候補） */
  otherNames: string[];
  /** ニュースのカテゴリ（メディア・イベントなど） */
  category: string | null;
  /** 情報源の種類（blog・web など）。web（公式サイトのニュース）は振り分けの画面で既にある出来事に紐付ける */
  channelKind: string | null;
  snippets: TriageSnippet[];
  /** 多いために出していない抜粋の数（決定記録 0080） */
  moreSnippets: number;
  /** 本人の欠席・休演の記載（最初の文）。無ければ null（決定記録 0080） */
  absence: string | null;
  images: TriageImage[];
  draft: DraftInput;
}

/**
 * 振り分けの絞り込み: すべて・言及あり・本人への言及あり・期への言及だけ・言及なし・
 * 言及なしのうちメンバーの名前も無い・言及なしのうちほかのメンバーの名前だけ
 */
export type TriageMentionFilter =
  "all" | "any" | "subject" | "group_only" | "none" | "unnamed" | "others_only";
/** 振り分けの情報源: すべて・メンバーのブログ・公式サイトのニュース */
export type TriageSource = "all" | "blog" | "news";

/** メニューに出す件数 */
export interface MenuCounts {
  pending: number;
  triage: { blog: number; news: number };
  /** 出来事の付いていない本人の画像（紐付けの画面。決定記録 0092） */
  linking?: number;
  /** 確かめていない顔（顔認識の画面） */
  faces?: number;
  /** 出番を決めていない動画（切り抜きの画面。決定記録 0097） */
  videos?: number;
}

// ---------------------------------------------------------------------------
// 紐付け（出来事の付いていない画像を出来事に付ける。設計書 決定記録 0092）
// ---------------------------------------------------------------------------

/** 紐付けの画面に出す出来事 */
export interface LinkingEvent {
  id: string;
  title: string | null;
  kind: string;
  startsOn: string | null;
  endsOn: string | null;
  datePrecision: string | null;
  parentId: string | null;
  parentTitle: string | null;
  part: string | null;
}

/** 候補の並べ方の手がかり */
export interface LinkingReason {
  kind: "name" | "title_part" | "same_image" | "song" | "people" | "used" | "date";
  strength: "strong" | "medium" | "weak";
  text: string;
}

export type LinkingTab = "todo" | "done";
/** 対象: すべて・本人の投稿・本人が写っている／撮影した画像 */
export type LinkingTarget = "all" | "own" | "subject";
export type LinkingSort = "published_desc" | "published_asc" | "strength" | "remaining";

export interface LinkingQuery {
  tab: LinkingTab;
  target: LinkingTarget;
  kind?: string;
  eventId?: string;
  strong?: boolean;
  sort: LinkingSort;
}

export interface LinkingListItem {
  postId: string;
  title: string | null;
  authorName: string | null;
  channelName: string;
  channelKind: string;
  publishedAt: string | null;
  imagesTotal: number;
  imagesRemaining: number;
  best: { event: LinkingEvent; strong: boolean; reasons: LinkingReason[] } | null;
}

export interface LinkingList {
  /** 絞り込んだ記事の数 */
  total: number;
  counts: { todo: number; done: number };
  /** 情報源の種類ごとの記事の数 */
  kinds: { kind: string; count: number }[];
  /** 候補に出てくる出来事と、その出来事が候補の記事の数（「候補の出来事」の絞り込み） */
  events: (LinkingEvent & { count: number })[];
  items: LinkingListItem[];
}

export interface LinkingImage {
  assetId: string;
  /** 原本を保存している素材（記録だけの素材は、同じ画像を保存している素材） */
  fileAssetId: string | null;
  /** 画像の URL（デモ版のみ） */
  previewUrl?: string;
  /** 本人の投稿の画像か（違えば、本人が写っている・撮影した画像） */
  own: boolean;
  /** 付いている出来事（画像からの紐付け） */
  events: LinkingEvent[];
  /** out_of_scope（関係ない）・event_created（出来事を作った） */
  decision: string | null;
}

/** まとまりの行の中の日程（決定記録 0094） */
export interface LinkingSchedule {
  event: LinkingEvent;
  reasons: LinkingReason[];
  daysAfter: number;
  usedInPost: boolean;
  /** 行の中で、いちばん当てはまりそうな日程（日程が 2 つ以上のとき） */
  best: boolean;
}

export interface LinkingCandidate {
  event: LinkingEvent;
  score: number;
  strong: boolean;
  /** 投稿の日付から見て、出来事（の終わり）が何日前か。出来事が後なら負 */
  daysAfter: number;
  reasons: LinkingReason[];
  usedInPost: boolean;
  /** 本人の出演の状態（日程は親の出来事のもの） */
  subjectStatus: ParticipantStatus | null;
  /** 本人の出演を付ける先（日程なら親の出来事） */
  statusEventId: string;
  /** 代表の写真（その出来事か、関わる出来事に付いている画像から 1 枚。衣装や会場を見比べるため） */
  cover?: { fileAssetId: string; previewUrl?: string } | null;
  /** 日程を持つまとまりの行なら、期間に入る日程（日付の順）。行を選ぶとまとまり全体、日程を選ぶとその日程に付く */
  schedules?: LinkingSchedule[];
}

export interface LinkingCard {
  post: {
    id: string;
    title: string | null;
    url: string | null;
    publishedAt: string | null;
    channelName: string;
    channelKind: string;
    authorName: string | null;
    text: string;
  };
  images: LinkingImage[];
  candidates: LinkingCandidate[];
  /** 候補を何か月さかのぼって出しているか */
  monthsBefore: number;
}
/** 振り分けの並び: 記事の古い順・新しい順・言及の強い順（本人への言及の数 → 期への言及の数） */
export type TriageSort = "oldest" | "newest" | "signal";
export type TriageCounts = Record<TriageMentionFilter, number>;

/** 出来事（仕事と公式の発表。設計書 決定記録 0020・0027） */
export type ParticipantStatus = "scheduled" | "appeared" | "not_appearing" | "cancelled";
export type DatePrecision = "day" | "month" | "year";

/** 出来事の一覧の 1 行 */
export interface EventSummary {
  id: string;
  kind: string;
  eventType: string | null;
  title: string;
  parentId: string | null;
  /** まとまりの題名（日程のとき。候補に添える） */
  parentTitle: string | null;
  /** 部（1 部・昼公演など） */
  part: string | null;
  /** 日程の件数（まとまりのとき。設計書 決定記録 0034） */
  scheduleCount: number;
  startsOn: string | null;
  endsOn: string | null;
  datePrecision: string | null;
  workName: string | null;
  /** 番組の回などの番号（「#368」と出す） */
  episodeNumber: number | null;
  /** レギュラーの印の作品の回・号か（日付だけでは「関連が高そうな出来事」に出さない。決定記録 0071） */
  regular?: boolean;
  /** 出典の URL が付いているか */
  hasSources: boolean;
  /** 蓄積対象の人物の出演の状態 */
  subjectStatus: ParticipantStatus | null;
  classification: Classification;
}

export interface EventParticipantView {
  entityId: string;
  entityName: string;
  role: string;
  status: ParticipantStatus;
  characterName: string | null;
}

/** 出来事 1 件（作る・直す画面） */
export interface EventDetail {
  id: string;
  kind: string;
  eventType: string | null;
  title: string;
  parentId: string | null;
  parentTitle: string | null;
  /** まとまりの種類（日程かどうかを見分ける） */
  parentKind: string | null;
  /** 部（1 部・昼公演など。日程のとき） */
  part: string | null;
  workId: string | null;
  workName: string | null;
  venueId: string | null;
  venueName: string | null;
  episodeNumber: number | null;
  startsOn: string | null;
  endsOn: string | null;
  datePrecision: string | null;
  startsAt: string | null;
  endsAt: string | null;
  sources: { url: string }[];
  /** 題名と違う呼び方（紐付けの候補を並べる手がかり。決定記録 0092） */
  aliases?: string[];
  classification: Classification;
  participants: EventParticipantView[];
  children: {
    id: string;
    kind: string;
    title: string;
    startsOn: string | null;
    endsOn: string | null;
    startsAt: string | null;
    datePrecision: string | null;
    venueName: string | null;
    part: string | null;
    /** 蓄積対象の人物の出演の状態 */
    subjectStatus: ParticipantStatus | null;
  }[];
  createdAt: string;
  updatedAt: string;
  createdByName: string | null;
  updatedByName: string | null;
  /** 見ている人が消せるか（管理者か作った本人で、何も紐付いていないとき。設計書 決定記録 0030） */
  canDelete: boolean;
  /** この出来事を指しているもの（素材の紐付け・取り込みの下書き・下の出来事）の数 */
  /** items は日程のセットリストの行の数（日程は中身があれば消せない。日程でなければ 0） */
  usage: { links: number; drafts: number; children: number; items?: number };
  /** この出来事に紐付いた素材（ニュース・ブログなど。出典として見せる） */
  materials: EventMaterial[];
  /**
   * 日程（まとまりの各日・各部）に紐付いた素材。まとまりの画面で総覧する（eventId はその日程）。
   * まとまり自体にも紐付いている投稿は materials に入れ、ここには入れない
   */
  scheduleMaterials?: (EventMaterial & { eventId: string })[];
  /** 中身の並び（セットリストの曲など） */
  items: EventItemView[];
}

/** 出典の URL に当たる、取り込み済みの素材 */
export interface SourcePreview {
  /** saved 保存済みの投稿 / triage 振り分け待ち / pending・on_hold 承認待ち */
  state: "saved" | "triage" | "pending" | "on_hold";
  postId: string | null;
  intakeId: string | null;
  title: string | null;
  channelName: string;
  publishedAt: string | null;
  publishedDate: string | null;
}

/** 出来事の中身の並びの 1 行（セットリストの曲など。設計書 決定記録 0034） */
export interface EventItemView {
  id: string;
  itemType: string;
  workId: string | null;
  workName: string | null;
  title: string | null;
  note: string | null;
  /** 素材が紐付いているか（紐付いている行は外せない） */
  linked: boolean;
}

/** 出来事に紐付いた素材（投稿 1 件） */
export interface EventMaterial {
  /** 投稿の id。承認前の下書き（デモ版）は null */
  postId: string | null;
  title: string | null;
  url: string | null;
  publishedAt: string | null;
  publishedDate: string | null;
  channelName: string;
  /** 情報源の種類（ニュースは web） */
  channelKind: string;
  /** part_of は本編（出来事そのものの映像・誌面など）、about は告知・記録（決定記録 0083） */
  role: string;
  /** 投稿の画像（並び順）。縮めた画像で並べ、押すと原本を開く */
  images: EventMaterialImage[];
  /** 投稿の動画・音声（原本を保存しているもの。並び順） */
  media: EventMaterialMedia[];
}

/** 出来事に紐付いた投稿の動画・音声 1 つ */
export interface EventMaterialMedia {
  assetId: string;
  mediaType: "video" | "audio";
  durationMs: number | null;
  byteSize: number | null;
  /** 表紙の画像（variant = preview）があるか。あれば縮めた画像を出す */
  hasPoster: boolean;
  /** 保存先で開く URL（Drive は、権限のある人だけが開ける） */
  openUrl: string | null;
}

/** 出来事に紐付いた投稿の画像 1 枚 */
export interface EventMaterialImage {
  assetId: string;
  /**
   * 原本を保存している素材（記録だけの素材は、同じ画像を保存している素材）。原本が無ければ null
   */
  fileAssetId: string | null;
  /** 画像の URL（デモ版のみ。本番は縮めた画像・原本を API から読む） */
  previewUrl?: string;
}

/** 出来事を作る・直すときに送るもの */
export interface EventInput {
  kind: string;
  eventType: string | null;
  title: string;
  parentId: string | null;
  workId: string | null;
  venueId: string | null;
  episodeNumber: number | null;
  /** 部（日程のとき） */
  part?: string | null;
  /** 題名と違う呼び方。送らなければ変えない */
  aliases?: string[];
  startsOn: string | null;
  endsOn: string | null;
  datePrecision: DatePrecision | null;
  startsAt: string | null;
  endsAt: string | null;
  sources: { url: string }[];
  classification: Classification;
  participants: {
    entityId: string;
    role: string;
    status: ParticipantStatus;
    characterName: string | null;
  }[];
  /** 中身の並び。送らなければ変えない */
  items?: {
    id: string | null;
    itemType: string;
    workId: string | null;
    title: string | null;
    note: string | null;
  }[];
}

/** 閲覧サイトから作れる作品・相手の種類 */
export type EditableEntityType = "person" | "work" | "organization" | "place";

/** 作品・相手の候補（名前で探した結果） */
export interface EntityOption {
  id: string;
  type: string;
  subtype: string | null;
  label: string;
}

export interface NewEntity {
  type: EditableEntityType;
  subtype: string | null;
  name: string;
  classification: Classification;
}

/** 出来事の記事（設計書 決定記録 0058）。ミーグリの日ごとの欄（同じ日の部はまとめる） */
export interface ArticleDay {
  date: string;
  outfitNote: string;
  /** 服装の分かる写真（素材の ID） */
  outfitAssets: string[];
  content: string;
  /** 同じ日の配信 */
  streams: { url: string; title: string; note: string }[];
}

export interface EventArticle {
  /** 自由記述 */
  body: string;
  days: ArticleDay[];
  updatedAt: string | null;
  authorName: string | null;
}

/** 中身の並び（セットリスト）の 1 行 */
export interface SetlistItem {
  id: string | null;
  /** song（曲）・mc・section（アンコールなどの区切り）など */
  itemType: string;
  workId: string | null;
  workName: string | null;
  title: string | null;
  note: string | null;
  /** 蓄積対象の人物の、この曲への参加（null は未確認。決定記録 0060） */
  subjectStatus?: ItemParticipation;
}

/** 曲ごとの参加。null は未確認 */
export type ItemParticipation = "appeared" | "not_appearing" | null;

/** 出来事のセットリスト（日程を持たない出来事は自分の、まとまりは日程ごと。決定記録 0060） */
export interface EventSetlist {
  eventId: string;
  title: string | null;
  startsOn: string | null;
  part: string | null;
  isSchedule: boolean;
  /** 日程を持つまとまりに残っている、以前の「全公演で共通の曲」（回数に数えない） */
  isLegacy: boolean;
  items: SetlistItem[];
}

export interface EventSetlistsView {
  /** 蓄積対象の人物 */
  subject: { id: string; name: string } | null;
  hasSchedule: boolean;
  setlists: EventSetlist[];
}

/** 作品にまとめる候補の出来事（設計書 決定記録 0080） */
export interface WorkGroupingEvent {
  id: string;
  title: string | null;
  kind: string;
  startsOn: string | null;
  datePrecision: string | null;
  episodeNumber: number | null;
  /** 題名から読んだ回・号の番号（付けるとき、番号が空なら入れる） */
  number: number | null;
  /**
   * stem: 名前が同じ（初めから選ぶ）。material: 紐付いた告知などに作品の名前がある（初めは選ばない。
   * 決定記録 0082）。title: 題名に作品の名前を含む（初めは選ばない）
   */
  match: "content" | "stem" | "material" | "title";
}

export interface GroupingWorkOption {
  id: string;
  name: string;
  subtype: string | null;
  regular: boolean;
}

/** まとめる候補（既にある作品か、題名から読んだ名前ごと） */
export interface WorkGroupingGroup {
  key: string;
  name: string;
  work: GroupingWorkOption | null;
  /** 作品を作るときの種類の初めの値 */
  subtype: string | null;
  events: WorkGroupingEvent[];
}

export interface WorkGrouping {
  groups: WorkGroupingGroup[];
  /** 付け先に選べる作品（楽曲・シングルなどを除く） */
  works: GroupingWorkOption[];
  /** 作品を指していない番組の回・掲載の数（作品にまとめない印のものは除く） */
  counts: { episodes: number };
  /** 「作品にまとめない」の印を付けた出来事（戻せるように見せる。決定記録 0082） */
  skipped: {
    id: string;
    title: string | null;
    kind: string;
    startsOn: string | null;
    datePrecision: string | null;
  }[];
}

/** 本人の出演の確認の 1 行（設計書 決定記録 0080） */
export interface ParticipationCheckEvent {
  id: string;
  title: string | null;
  kind: string;
  startsOn: string | null;
  endsOn: string | null;
  datePrecision: string | null;
  parentTitle: string | null;
  workName: string | null;
  regular: boolean;
  /** 付いている役割（付いていなければ、種類ごとの初めの値） */
  role: string;
  /** 付いている状態（付いていなければ null） */
  status: ParticipantStatus | null;
}

/** 本人の出演の確認（設計書 決定記録 0080） */
export interface ParticipationCheck {
  subject: { id: string; name: string } | null;
  /** 予定のまま日付を過ぎた出来事 */
  overdue: ParticipationCheckEvent[];
  /** 本人の出演が付いていない出来事（日程は除く） */
  missing: ParticipationCheckEvent[];
  counts: { overdue: number; missing: number };
}

/** 人物の一覧の 1 行（設計書 決定記録 0079） */
export interface PersonSummary {
  id: string;
  name: string;
  reading: string | null;
  subtype: string | null;
  /** 蓄積対象の人物か */
  archiveSubject: boolean;
  /** 所属（グループ・期） */
  groups: { id: string; name: string; subtype: string | null }[];
  counts: {
    /** 発信した投稿 */
    posts: number;
    /** ほかの人・公式・媒体の投稿で触れられた投稿 */
    mentioned: number;
    /** この人が蓄積対象の人物に触れた投稿 */
    mentionsSubject: number;
    /** 写っている素材 */
    appears: number;
    /** 出演の記録 */
    events: number;
  };
}

/** 人物の画面の見出し（設計書 決定記録 0079） */
export interface PersonView {
  person: {
    id: string;
    name: string;
    reading: string | null;
    aliases: string[];
    subtype: string | null;
    archiveSubject: boolean;
  };
  /** 蓄積対象の人物（メンバーの画面から、その人への言及を開くため） */
  subject: { id: string; name: string } | null;
  relations: {
    id: string;
    relation: string;
    /** out はこの人が主語（〇〇の一員）、in はこの人が目的語 */
    direction: "out" | "in";
    other: { id: string; name: string; type: string; subtype: string | null };
    validFrom: string | null;
    validTo: string | null;
  }[];
  statements: {
    id: string;
    property: string;
    value: string;
    valueEntityId: string | null;
    statedOn: string | null;
    validFrom: string | null;
    validTo: string | null;
    speakerType: string;
    speaker: { id: string; name: string } | null;
    post: { id: string; title: string | null } | null;
    classification: Classification;
  }[];
  counts: {
    posts: number;
    mentioned: number;
    appears: number;
    events: { appeared: number; scheduled: number; notAppearing: number; cancelled: number };
  };
  /** 発言の情報源の種類ごとの件数 */
  postKinds: { kind: string; count: number }[];
  /** 言及した人ごとの件数（発信者の分からないものは id が null） */
  speakers: { id: string | null; name: string | null; type: string | null; count: number }[];
  /** この人が蓄積対象の人物に触れた投稿の数（蓄積対象の人物の画面では null） */
  mentionsOfSubject: number | null;
}

/** 人物の発言（発信した投稿）の 1 行 */
export interface PersonPost {
  postId: string;
  title: string | null;
  /** 投稿の日時（無ければ日付） */
  date: string | null;
  /** 日付だけのときの細かさ */
  precision: string | null;
  channelName: string;
  channelKind: string;
  availability: string | null;
  images: number;
  /** 本文の冒頭 */
  head: string | null;
}

/** 抜き出し。match は名前が一致した部分（無ければ空） */
export interface MentionSnippet {
  before: string;
  match: string;
  after: string;
}

/** 人物への言及（ほかの人・公式・媒体の投稿で触れたもの）の 1 行 */
export interface PersonMention {
  postId: string;
  title: string | null;
  date: string | null;
  precision: string | null;
  channelName: string;
  channelKind: string;
  /** 言及した人（投稿の発信者）。分からなければ null */
  speaker: { id: string; name: string; type: string | null } | null;
  /** 人が「関係あり」の印を付けた段落から抜き出したか（決定記録 0056） */
  marked: boolean;
  snippets: MentionSnippet[];
}

/** 人物の出演の 1 行 */
export interface PersonEvent {
  id: string;
  title: string | null;
  kind: string;
  startsOn: string | null;
  endsOn: string | null;
  datePrecision: string | null;
  episodeNumber: number | null;
  parentId: string | null;
  work: { id: string; name: string; regular: boolean } | null;
  role: string;
  status: ParticipantStatus;
  characterName: string | null;
}

/** 作品の一覧の 1 行（設計書 決定記録 0065） */
export interface WorkSummary {
  id: string;
  name: string;
  subtype: string | null;
  /** レギュラーの印（回・号を作品の画面で扱い、出来事の一覧に出さない。決定記録 0071） */
  regular: boolean;
  /** その作品を指す回・号（出来事）の数 */
  events: number;
  /** 作品全体の出来事（決定記録 0088）。まだ作っていなければ null */
  wholeId: string | null;
  /** いちばん新しい回・号の日付 */
  latest: string | null;
  /** 紐付いた素材の数（目安） */
  materials: number;
}

/** 作品の画面（設計書 決定記録 0065） */
export interface WorkView {
  work: {
    id: string;
    name: string;
    subtype: string | null;
    reading: string | null;
    /** レギュラーの印（決定記録 0071） */
    regular: boolean;
  };
  subject: { id: string; name: string } | null;
  /** 作品全体の出来事（回・号に依らない素材の置き場。決定記録 0088）。まだ作っていなければ null */
  whole: { id: string; materials: number } | null;
  events: {
    id: string;
    title: string | null;
    kind: string;
    startsOn: string | null;
    datePrecision: string | null;
    episodeNumber: number | null;
    parentId: string | null;
    subjectStatus: string | null;
    materials: number;
  }[];
  /** 回・号（とその中身）に紐付いた投稿の画像と、作品に直接紐付けた素材（新しい順） */
  images: {
    assetId: string;
    fileAssetId: string | null;
    postId: string;
    postTitle: string | null;
    publishedAt: string | null;
    publishedDate: string | null;
    channelName: string;
    /** どの回・号のものか。作品に直接紐付けたものは null */
    eventId: string | null;
    eventTitle: string | null;
    eventStartsOn: string | null;
    subjectAppears: boolean;
  }[];
  /** 出し切れなかった画像があるか */
  moreImages: boolean;
  /** 作品が発信した投稿のうち、画像の無いもの（記録だけの投稿・動画など。新しい順。決定記録 0099） */
  postsWithoutImages: {
    id: string;
    title: string | null;
    publishedAt: string | null;
    publishedDate: string | null;
    channelName: string;
    eventId: string | null;
    eventTitle: string | null;
  }[];
  /** 出し切れなかった投稿があるか */
  morePosts: boolean;
}

/** ダッシュボードの例に出す出来事（設計書 決定記録 0063） */
export interface DashboardEvent {
  id: string;
  title: string | null;
  /** 日程なら、まとまりの ID と題名 */
  parentId: string | null;
  parentTitle: string | null;
  startsOn: string | null;
  /** 参加が未確認の曲の数（参加の欄だけ） */
  songs?: number;
}

/** ダッシュボード（設計書 決定記録 0063） */
export interface Dashboard {
  subject: { id: string; name: string } | null;
  /** やること（作業者・運営者だけ。閲覧者は null） */
  tasks: {
    pending: number;
    /** 承認待ちのいちばん古い取り込みの日時 */
    pendingOldest: string | null;
    triage: { blog: number; news: number };
    missingFiles: {
      count: number;
      posts: { id: string; title: string | null; publishedAt: string | null; files: number }[];
    };
    /** 蓄積対象の人物がいなければ null */
    unknownParticipation: { count: number; events: DashboardEvent[] } | null;
    setlistMissing: { count: number; events: DashboardEvent[] } | null;
    overdue: { count: number; events: DashboardEvent[] };
    /** 本人の出演が付いていない出来事（日程は除く。決定記録 0080）。蓄積対象の人物がいなければ null */
    participationMissing: { count: number; events: DashboardEvent[] } | null;
    /** 作品を指していない番組の回・掲載（号）（決定記録 0080） */
    episodesWithoutWork: { count: number; events: DashboardEvent[] };
    /** 出来事の付いていない本人の画像（紐付けの画面。決定記録 0092）。蓄積対象がいなければ null */
    unlinkedImages?: number | null;
    /** 確かめていない顔（顔認識の画面） */
    pendingFaces?: number;
    /** 出番を決めていない動画（切り抜きの画面。決定記録 0097） */
    openVideos?: number;
    /** 似た画像の「重複の疑い」の組の数と、見た目のハッシュをまだ計算していない保存済みの画像の数（決定記録 0069） */
    similarImages: { count: number; unhashed: number };
  } | null;
  data: {
    posts: { channelId: string; name: string; kind: string; count: number }[];
    /** stored は、原本を手元に持っている数（原本を保存する素材で、原本のファイルの記録があるもの） */
    assets: { mediaType: string; count: number; stored: number }[];
    /** まとまり・日程を持たない出来事の種類ごとの数（日程は schedules に分ける） */
    events: { kind: string; count: number }[];
    schedules: number;
    people: number;
    songs: number;
    postsRange: { oldest: string | null; newest: string | null };
    /** 本人が書いた文章（本文を持つ投稿）の、情報源の種類ごとの数。蓄積対象の人物がいなければ null */
    writings: { kind: string; count: number }[] | null;
  };
  recent: {
    /** この 7 日間（JST の暦日、古い順） */
    days: { date: string; approved: number; rejected: number; discarded: number }[];
    approved: {
      postId: string | null;
      title: string | null;
      channel: string;
      reviewedAt: string;
    }[];
  };
}

export interface EventArticleView {
  article: EventArticle | null;
}

/** 楽曲リスト（設計書 決定記録 0059） */
export interface SongTrack {
  songId: string;
  name: string;
  position: number | null;
  isTitle: boolean;
  /** 収録された盤（空なら全部の盤） */
  editions: string[];
}

export interface SongRelease {
  id: string;
  subtype: string;
  name: string;
  /** 発売日（JST の暦日） */
  releasedOn: string | null;
  tracks: SongTrack[];
}

export interface SongSummary {
  id: string;
  name: string;
  /** 披露の回数（セットリストから。決定記録 0060） */
  performed: number;
  /** そのうち蓄積対象の人物が参加した・参加しなかった回数（残りは未確認） */
  appeared: number;
  notAppearing: number;
  /** シングル・アルバムに収録されているか */
  inRelease: boolean;
}

export interface SongList {
  subject: { id: string; name: string } | null;
  releases: SongRelease[];
  songs: SongSummary[];
}

export interface SongDetail {
  id: string;
  name: string;
  reading: string | null;
  releases: {
    id: string;
    subtype: string;
    name: string;
    position: number | null;
    isTitle: boolean;
    releasedOn: string | null;
  }[];
  subject: { id: string; name: string } | null;
  /** 披露の履歴（新しい順）。日程なら、まとまり（ツアー）も付ける */
  performances: {
    itemId: string;
    eventId: string;
    title: string;
    kind: string;
    startsOn: string | null;
    part: string | null;
    parentId: string | null;
    parentTitle: string | null;
    parentKind: string | null;
    subjectStatus: ItemParticipation;
  }[];
}

export interface SongImportResult {
  releases: { created: number; updated: number };
  songs: { created: number };
  tracks: { created: number; updated: number };
}

export interface ArchiveSource {
  /** デモ版かどうか（画面に表示する） */
  readonly demo: boolean;
  viewer(): Promise<Viewer>;
  /** 一覧（古い順。上限 200 件。承認済み・却下は判断の新しい順）。kind で情報源の種類に絞る（決定記録 0068） */
  listIntake(state: IntakeState, sort?: IntakeSort, kind?: string): Promise<IntakeSummary[]>;
  /** その状態の、情報源の種類ごとの件数（種類で絞り込む選択肢に出す） */
  intakeKinds(state: IntakeState): Promise<IntakeKindCount[]>;
  /** 下書きの画像ごとの、見た目が似た保存済みの画像（決定記録 0069） */
  similarImages(intakeId: string): Promise<ImageSimilarity[]>;
  /** 似た画像の「重複の疑い」の組（古い順に最大 100 組）と、全部の組の数 */
  listDuplicates(): Promise<{ total: number; items: DuplicatePair[] }>;
  /** 作業履歴（新しい順。決定記録 0101）。before は、これより前の番号を読むとき */
  workLog(filter: { kind?: WorkerKind; userId?: string; before?: number }): Promise<WorkLog>;
  /** その作業で書き換えた・消した行の、前と後 */
  workChanges(id: number): Promise<{ changes: WorkChange[]; total: number }>;
  /** 組を「同じ画像」か「別の画像」に決める。ファイルは動かさない */
  decideDuplicate(id: string, decision: "same" | "distinct"): Promise<void>;
  /** その状態の本当の件数（一覧の上限に関わらない） */
  countIntake(state: IntakeState): Promise<number>;
  getIntake(id: string): Promise<IntakeDetail>;
  /** 出来事の記事と、記事に出すセットリスト（設計書 決定記録 0058） */
  getEventArticle?(eventId: string): Promise<EventArticleView>;
  saveEventArticle?(eventId: string, article: { body: string; days: ArticleDay[] }): Promise<void>;
  /** 中身の並び（セットリスト）だけを入れ替える */
  saveEventItems?(eventId: string, items: SetlistItem[]): Promise<void>;
  /** 出来事のセットリストと、曲ごとの参加（決定記録 0060） */
  getEventSetlists?(eventId: string): Promise<EventSetlistsView>;
  /** 連載・企画（シリーズ）の一覧（決定記録 0064） */
  listSeries?(): Promise<RefLabel[]>;
  /** 作品の一覧と作品の画面（決定記録 0065） */
  listWorks?(filter: { subtype?: string; query?: string }): Promise<WorkSummary[]>;
  /** 本人の出演の確認（予定のまま日付を過ぎたもの・付いていないもの。決定記録 0080） */
  getParticipationCheck(): Promise<ParticipationCheck>;
  /** 本人の出演の状態を付ける（付いていれば状態を直し、無ければ役割を付けて足す） */
  setSubjectParticipation(eventId: string, status: ParticipantStatus, role?: string): Promise<void>;
  /** 作品にまとめる候補（作品を指していない出来事。決定記録 0080） */
  getWorkGrouping(): Promise<WorkGrouping>;
  /** 選んだ出来事を作品に付ける（作品を指していないものだけ。作業者・運営者） */
  attachToWork(workId: string, eventIds: string[]): Promise<{ attached: number; skipped: number }>;
  /** 「作品にまとめない」の印を付ける（skip が false なら外す）。作品を指しているものは変えない（決定記録 0082） */
  setNoWork(eventIds: string[], skip: boolean): Promise<{ changed: number }>;
  /** 人物の一覧（蓄積対象の人物が先。設計書 決定記録 0079） */
  listPeople(query?: string): Promise<PersonSummary[]>;
  /** 人物の画面の見出し（所属・言明・件数・言及した人ごとの件数） */
  getPerson(id: string): Promise<PersonView>;
  /** 人物の発言（発信した投稿）。新しい順 */
  listPersonPosts(
    id: string,
    filter: { kind?: string },
    page: { offset: number; limit: number },
  ): Promise<{ items: PersonPost[]; hasMore: boolean }>;
  /** 人物への言及。新しい順。speaker で言及した人を絞る（"none" は発信者の分からないもの） */
  listPersonMentions(
    id: string,
    filter: { speaker?: string },
    page: { offset: number; limit: number },
  ): Promise<{ items: PersonMention[]; hasMore: boolean }>;
  /** 人物の出演 */
  listPersonEvents(id: string): Promise<PersonEvent[]>;
  getWork?(id: string): Promise<WorkView>;
  /** 作品全体の出来事を返す。無ければ作る（作業者・運営者。決定記録 0088） */
  ensureWorkWhole?(workId: string): Promise<{ id: string; title: string }>;
  /** 作品のレギュラーの印を付け外しする（作業者・運営者。決定記録 0071） */
  setWorkRegular?(id: string, regular: boolean): Promise<void>;
  /**
   * 作品の回・号をまとめて作る（作業者・運営者。決定記録 0072）。dryRun なら作らずに、作るもの・
   * 飛ばすもの（既にある回）だけを返す
   */
  addWorkEpisodes?(
    id: string,
    episodes: EpisodeRow[],
    dryRun: boolean,
  ): Promise<{
    created: { index: number; id: string | null; title: string }[];
    skipped: { index: number; reason: string }[];
  }>;
  /** ダッシュボード（決定記録 0063） */
  getDashboard?(): Promise<Dashboard>;
  /** 確かめていない顔（精度に効く順。決定記録 0100）と、全部の数。entityId でその人が候補の 1 位の顔だけ */
  listFaceReview?(entityId?: string): Promise<{ totalPending: number; items: FaceReviewItem[] }>;
  /** 顔ごとに「この人」「違う」を決める（作業者・運営者）。決めた数と、既に決まっていた顔を返す */
  decideFaces?(items: FaceDecision[]): Promise<{ decided: number; skipped: string[] }>;
  /** 人ごとの確かめた結果と、取り違えた組 */
  faceStats?(): Promise<FaceStats>;
  /** お手本を育てるのを試した結果（新しい順）と、確かめた顔の今の数。API が古ければ null（決定記録 0100） */
  faceLearning?(): Promise<{ judged: number; runs: FaceLearningRun[] } | null>;
  /** 判定済みの顔（確かめた新しい順）。before に前の頁の最後の reviewedAt を渡すと続き */
  listFaceDecided?(filter: {
    entityId?: string;
    state?: "accepted" | "rejected";
    before?: string;
  }): Promise<FaceDecidedItem[]>;
  /** 判定を取り消し、確かめていない顔に戻す */
  undoFace?(id: string): Promise<void>;
  /** 切り抜き: 動画の一覧（50 件ずつ）と件数（決定記録 0097） */
  listVideos?(view: VideoView, offset?: number): Promise<VideoList>;
  /** 切り抜き: 動画 1 本の場面・出番・切り抜き */
  getVideo?(sha256: string): Promise<VideoDetail>;
  /** 切り抜き対象外にする（not_needed）・切り抜く方に戻す（needed）。まとめて */
  reviewVideos?(sha256s: string[], decision: "needed" | "not_needed"): Promise<void>;
  /** 出番を決める。残したときは切り抜きの ID を返す */
  decideVideo?(sha256: string, decision: VideoDecision): Promise<string | null>;
  /** 出番の判断を取り消す（その出番から残した切り抜きも消える） */
  undoAppearance?(id: string): Promise<void>;
  /** 残した切り抜き（新しい順、50 件ずつ）と全部の数 */
  listVideoClips?(offset?: number): Promise<{ total: number; items: VideoClipCard[] }>;
  updateVideoClip?(
    id: string,
    clip: { startMs: number; endMs: number; memo: string },
  ): Promise<void>;
  removeVideoClip?(id: string): Promise<void>;
  /** 場面の小さい画像を並べた画像。読めなければ null */
  sceneSheet?(
    sha256: string,
    sheet: number,
    version: string | null,
  ): Promise<{ url: string; release: () => void } | null>;
  /** 紐付け: 出来事の付いていない画像のある記事の一覧（決定記録 0092） */
  listLinking?(query: LinkingQuery): Promise<LinkingList>;
  /** 紐付け: 記事の画像と、出来事の候補 */
  getLinkingPost?(postId: string): Promise<LinkingCard>;
  /** 紐付け: 画像を出来事に付ける。created は「新しい出来事を作る」から付けたとき */
  linkImages?(assetIds: string[], eventId: string, created?: boolean): Promise<void>;
  /** 紐付け: 画像から出来事への紐付けを外す */
  unlinkImage?(assetId: string, eventId: string): Promise<void>;
  /** 紐付け: 画像を「関係ない」にする */
  markUnrelated?(assetIds: string[]): Promise<void>;
  /** 紐付け: 「関係ない」を取り消す */
  undoUnrelated?(assetId: string): Promise<void>;
  /** 曲ごとの参加を付ける・外す（null は未確認に戻す） */
  setItemParticipation?(itemId: string, entityId: string, status: ItemParticipation): Promise<void>;
  /** 楽曲リスト（設計書 決定記録 0059） */
  listSongs?(): Promise<SongList>;
  getSong?(id: string): Promise<SongDetail>;
  /** 楽曲リストをまとめて入れる（運営者だけ。何度入れても重ならない） */
  importSongs?(data: unknown): Promise<SongImportResult>;
  /**
   * 下書きに付いた動画・音声（仮置きのファイル）を読み、再生用の URL を返す。大きいので、承認の画面で
   * 「読み込んで再生」を押したときだけ読む。使い終わった URL は呼ぶ側が片付ける
   */
  loadIntakeMedia?(intakeId: string, sha256: string): Promise<string>;
  /**
   * 素材の縮めた画像（保存した原本から作ったもの）の表示用の URL を返す。読めなければ null。
   * 使い終わったら release を呼ぶ。無ければ、AssetCard.imageUrl を使う（デモ版）
   */
  assetThumbnail?(assetId: string): Promise<{ url: string; release: () => void } | null>;
  /**
   * 動画・音声の素材の原本を再生する URL を返す。API が期限つきの住所を渡せれば、必要な所だけ読む
   * （決定記録 0097）。渡せなければ丸ごと読む（大きすぎるものは SourceError の 413）
   */
  assetMedia?(assetId: string): Promise<{ url: string; release: () => void }>;
  /**
   * 素材に紐付いているもの（アセットの画面で画像を開いたときに横に出す）。asset は素材から（写っている人・出来事など）、
   * post はその素材の投稿から（書いた人・言及・出来事など）
   */
  getAssetLinks(
    assetId: string,
    postId: string | null,
  ): Promise<{
    asset: { role: string; target: RefLabel }[];
    post: { role: string; target: RefLabel }[];
  }>;
  /** 画像の素材の原本（縮めた画像から開く元の画像）。読めなければ null */
  assetOriginal?(assetId: string): Promise<{ url: string; release: () => void } | null>;
  /**
   * 下書きに付いたファイル（取り込んだ画像・保存した Web ページ）を読む。数が多く大きいので、下書きとは別に読み、
   * 読めたものから onFile で知らせる。戻り値を呼ぶと、読むのをやめて片付ける。
   * 無ければ、getIntake の previews・pageHtml だけを使う（デモ版）
   */
  loadIntakeFiles?(detail: IntakeDetail, onFile: (file: IntakeFile) => void): () => void;
  /**
   * 承認・却下・保留。承認では、直した下書きを一緒に送れる。filesFailed は保存できなかったファイルの数。
   * basedOn は、開いたときの下書きの取り込んだ日時。開いている間に置き換わっていたら、承認を断る（決定記録 0054）
   */
  decide(
    id: string,
    decision: Decision,
    options?: { draft?: DraftInput; note?: string; basedOn?: string },
  ): Promise<ApproveOutcome>;
  /** 却下を取り消し、承認待ちに戻す（却下した直近 10 件だけ。決定記録 0043） */
  reopenIntake(id: string): Promise<void>;
  /**
   * 振り分け待ち・承認待ちの下書きの、規則の紐付け（言及・発信者）を今の別名・情報源で付け直す（運営者だけ）。
   * checked は見た件数、updated は書き換えた件数
   */
  redetectIntake(): Promise<{ checked: number; updated: number }>;
  /**
   * 承認を取り消し、承認待ちに戻す（運営者だけ。直近に承認した 10 件だけ。決定記録 0075）。
   * 承認で足した投稿・素材・紐付けを外し、ファイルを仮置きの場所へ戻す
   */
  undoApproval(id: string): Promise<void>;
  /** 承認で素材にしなかった画像を、下書きに戻す（決定記録 0089）。missing はごみ箱からも消えて戻せなかった数 */
  restoreIntakeImages?(id: string): Promise<{ restored: number; missing: number }>;
  labels(refs: { id: string; type: RefLabel["type"] }[]): Promise<RefLabel[]>;
  /** 紐付けの行き先の候補を名前で探す */
  findRefs(query: string): Promise<RefLabel[]>;
  /** 登場する人・写っている人のタグ付けの候補（entities.attributes.tag_candidate） */
  listTagCandidates(): Promise<RefLabel[]>;
  /** 持ち主が登録されている、そのサービスのアカウント（出典元を選ぶ欄。決定記録 0102） */
  listPostedAccounts(service: AccountService): Promise<PostedAccount[]>;
  /**
   * 本文・キャプション・誌面の文字・書き起こしを探す。書いた人・情報源の種類・期間で絞り、並べ方を選び、
   * offset から limit 件を読む。total は条件に合う全部の件数（Issue #220）
   */
  search(
    query: string,
    options?: TextSearchOptions,
    page?: { offset: number; limit: number },
  ): Promise<{ items: SearchHit[]; total: number }>;
  /** 名前・別名で探す（出来事・作品・人物・楽曲。Issue #220） */
  searchNames(query: string): Promise<NameHits>;
  /** 投稿の題名（SNS ならアカウント名を含む）で探す。新しい順に上限 50 件（Issue #66） */
  searchPostTitles(query: string): Promise<PostTitleHit[]>;
  /**
   * 画像を渡して、見た目が似た保存済みの画像を探す（近い順。渡した画像は保存しない。Issue #226）。
   * 見た目のハッシュは API が計算するので、デモ版には無い
   */
  lookupImage?(image: Blob): Promise<ImageLookupMatch[]>;
  getPost(id: string): Promise<PostView>;
  /**
   * 要らない素材（画像・動画など）を外す。素材と、その紐付け・文字を消し、原本は却下の場所へ移す（消さない）。
   * 本文・保存したページは外せない（設計書 決定記録 0045）
   */
  removeAsset(assetId: string): Promise<void>;
  /**
   * 承認の後に保存できなかったファイルの保存をやり直す（仮置きの場所に残っていれば移す）。
   * stored は今回保存できた数、missing は残った「原本の無い素材」の数
   */
  retryPostFiles(postId: string): Promise<{ stored: number; missing: number }>;
  /** 取り込んだ投稿を直すために、今の中身を下書きの形で読む（運営者だけ。決定記録 0076） */
  getPostEdit(postId: string): Promise<PostEdit>;
  /** 直した下書きを保存する（違いだけを反映する。開いた後にほかで変わっていたら断る） */
  savePostEdit(postId: string, draft: DraftInput, basedOn: string): Promise<void>;
  /**
   * 素材の一覧（既定は投稿の新しい順。同じファイルの重複は除く）。offset から limit 件と、条件に合う全部の件数
   */
  listAssets(
    filter: AssetFilter,
    page: { offset: number; limit: number },
  ): Promise<{ items: AssetCard[]; hasMore: boolean; total: number }>;
  /** 素材の一覧の絞り込みの選択肢（撮影した人・年月） */
  assetOptions(mediaType: string): Promise<AssetOptions>;
  /** 情報源の一覧（絞り込みの選択肢） */
  listChannels(): Promise<{ id: string; name: string }[]>;
  /** メニューに出す件数（承認待ち、ブログ・ニュースの振り分け待ち。決定記録 0038）。1 回で数える */
  menuCounts(): Promise<MenuCounts>;
  /** 振り分け待ちの記事（決定記録 0021）。条件に当てはまるものを上限 50 件（本番）。件数は本当の数 */
  listTriage(options?: {
    mention?: TriageMentionFilter;
    sort?: TriageSort;
    source?: TriageSource;
    /** 言葉で探す（空白で区切ると複数）。含むものを先に並べ、その後は sort の順 */
    query?: string;
  }): Promise<{
    items: TriageItem[];
    total: number;
    counts: TriageCounts;
    /** 探す言葉を含む記事の数（探していなければ null） */
    queryMatches: number | null;
  }>;
  /** 残す。写っている画像の選択などを直した下書きを送り、承認待ちへ進める */
  keepTriage(id: string, draft: DraftInput): Promise<void>;
  /**
   * 残して、そのまま承認する（ニュースを出来事に紐付けるとき）。1 回の処理で行い、失敗したら振り分け待ちのまま
   */
  keepAndApprove(id: string, draft: DraftInput): Promise<ApproveOutcome>;
  /** 言及なしにする（まとめて）。確認済みの記録だけを残し、下書きと仮置きのファイルを消す */
  discardTriage(
    ids: string[],
  ): Promise<{ done: string[]; failed: { id: string; error: string }[] }>;
  /** 言及なしの置き場（直近 10 件。新しい順。管理者だけ。決定記録 0031） */
  listDiscarded(): Promise<DiscardedItem[]>;
  /** 言及なしを取り消し、振り分け待ちに戻す（管理者だけ） */
  restoreDiscarded(id: string): Promise<void>;
  /** 招待リンクを作る（管理者だけ。決定記録 0019） */
  createInvite(note?: string): Promise<CreatedInvite>;
  listInvites(): Promise<InviteView[]>;
  revokeInvite(id: string): Promise<void>;
  /** 招待リンクを使って、ログインした人を登録する。登録された役割を返す */
  acceptInvite(token: string): Promise<Role>;
  listMembers(): Promise<MemberView[]>;
  /** 閲覧者を外す（管理者は外せない） */
  removeMember(discordUserId: string): Promise<void>;
  /** 作業者・閲覧者を切り替える（運営者だけ。運営者は切り替えない） */
  setMemberRole(discordUserId: string, role: "worker" | "viewer"): Promise<void>;
  /** 出来事の一覧（日付の新しい順。題名・作品名で探す、種類・期間（JST の暦日）で絞る） */
  /** schedule: hide で日程（まとまりの各日・各部）を出さない（設計書 決定記録 0034） */
  /** regular: hide でレギュラーの作品の回・号を出さない（設計書 決定記録 0071） */
  listEvents(filter?: {
    query?: string;
    kind?: string;
    from?: string;
    to?: string;
    schedule?: "hide" | "include";
    regular?: "hide" | "include";
  }): Promise<{
    items: EventSummary[];
    total: number;
  }>;
  getEvent(id: string): Promise<EventDetail>;
  /** 出来事を作る（id が null）・直す。出来事の ID を返す */
  saveEvent(id: string | null, input: EventInput): Promise<string>;
  /** 出来事を消す（管理者と作った本人。素材が紐付いていないときだけ） */
  deleteEvent(id: string): Promise<void>;
  /** 保存済みの投稿を、後からこの出来事の素材として紐付ける（設計書 決定記録 0044） */
  linkEventMaterial(eventId: string, postId: string): Promise<void>;
  /** 投稿をこの出来事の素材から外す（投稿・素材そのものは消さない） */
  unlinkEventMaterial(eventId: string, postId: string): Promise<void>;
  /** 紐付けた投稿を、出来事の本体（part_of）か告知・記録（about）にする（決定記録 0083） */
  setEventMaterialRole(eventId: string, postId: string, role: "about" | "part_of"): Promise<void>;
  /** 出典の URL の見出し（取り込み済みの素材だけから探す。無ければ null） */
  previewSource(url: string): Promise<SourcePreview | null>;
  /** 作品・相手を名前で探す */
  findEntities(query: string, types: readonly string[]): Promise<EntityOption[]>;
  /** 作品・相手を作る。同じ種類・同じ名前があれば、それを返す */
  createEntity(entity: NewEntity): Promise<EntityOption & { created: boolean }>;
  /** 蓄積対象の人物（出来事を作るとき、出演の行を最初から置く） */
  listArchiveSubjects(): Promise<RefLabel[]>;
  /**
   * 蓄積対象のグループ（期など）。投稿がその名前に触れていれば、その場で作る出来事の本人の出演を
   * 「予定」にする（決定記録 0080）。無い情報源では使わない
   */
  listArchiveSubjectGroups?(): Promise<RefLabel[]>;
}

/** API・データベースから返った失敗を、画面にそのまま出せる文にしたもの */
export class SourceError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly issues: IntakeIssue[] = [],
  ) {
    super(message);
    this.name = "SourceError";
  }
}
