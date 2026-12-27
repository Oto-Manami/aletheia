// ファイル実体の保存先
//
// 保存先ごとの処理はこのパッケージに閉じ込める（決定記録 0001: 保存先を差し替えられる作りにする）。
// データベースには provider と storage_key（保存先での ID）だけを持つ。

/** 保存先の中の場所（フォルダの並び） */
export type FolderPath = readonly string[];

export interface StoredFile {
  /** 保存先での ID。Drive ならファイル ID */
  key: string;
}

/** ファイルの一部（start から end まで。end を含む）を読む流れ。size はファイル全体の大きさ */
export interface FileRange {
  body: ReadableStream<Uint8Array>;
  start: number;
  end: number;
  size: number;
}

export interface FileStore {
  /** asset_files.provider に記録する名前 */
  readonly provider: string;
  /** ファイルを置く。フォルダが無ければ作る */
  put(
    folder: FolderPath,
    name: string,
    bytes: Uint8Array,
    contentType: string,
  ): Promise<StoredFile>;
  /**
   * 大きいファイル（数 GB の動画など）を、メモリに丸ごと載せずに置く。chunks を読みながら送る。
   * 合わせた大きさが size と違えば失敗する。無い保存先は putFromStream が丸ごと読んで put する（設計書 決定記録 0091）
   */
  putStream?(
    folder: FolderPath,
    name: string,
    chunks: AsyncIterable<Uint8Array>,
    size: number,
    contentType: string,
  ): Promise<StoredFile>;
  /** ファイルを別の場所・名前に移す（中身は変えない）。移した後の ID を返す（保存先によっては変わる） */
  move(key: string, folder: FolderPath, name: string): Promise<StoredFile>;
  /** ファイルの中身を読む（完全性の照合に使う） */
  get(key: string): Promise<Uint8Array>;
  /**
   * ファイルの start から end まで（end を含む。省けば終わりまで）を、メモリに丸ごと載せずに読む。
   * 大きい動画を、必要な所だけ読んで再生するのに使う（設計書 決定記録 0097）。
   * start がファイルの大きさ以上なら null
   */
  openRange?(key: string, start: number, end?: number): Promise<FileRange | null>;
  /** ファイルを削除する（戻せない）。仮置きのファイルを片付けるときは trash を使う */
  remove(key: string): Promise<void>;
  /** ファイルをごみ箱に移す（保存先によっては、しばらく戻せる）。無ければ何もしない */
  trash(key: string): Promise<void>;
  /**
   * ごみ箱に移したファイルを、元の場所に戻す。戻せたら true、ごみ箱に無い・ごみ箱の無い保存先は false
   * （承認で素材にしなかった画像を、承認の取り消しで戻すのに使う。設計書 決定記録 0089）
   */
  untrash?(key: string): Promise<boolean>;
  /**
   * ファイルが今どのフォルダにあるか（最上位のフォルダからの並び）。無い・最上位のフォルダの外にあるときは null。
   * 仮置きのファイルを動かす・消す前に、本当に仮置きの場所にあるかを確かめるのに使う（設計書 決定記録 0048）
   */
  locate(key: string): Promise<FolderPath | null>;
}

export interface FolderEntry {
  name: string;
  /** 保存先でのフォルダの ID */
  key: string;
}

export interface FileEntry {
  name: string;
  /** 保存先でのファイルの ID（StoredFile.key と同じ） */
  key: string;
  /** 保存先に置いた日時（ISO 8601）。分からなければ null */
  createdAt: string | null;
}

/** フォルダの単位で扱う保存先（バックアップの置き場所。決定記録 0016） */
export interface FolderStore {
  /** フォルダの直下のフォルダの一覧。フォルダが無ければ作る */
  listFolders(folder: FolderPath): Promise<FolderEntry[]>;
  /** フォルダの直下のファイルの一覧（ごみ箱のものは除く）。フォルダが無ければ作る */
  listFiles(folder: FolderPath): Promise<FileEntry[]>;
  /** フォルダを中身ごとごみ箱に移す（すぐには消えない） */
  trashFolder(key: string): Promise<void>;
}
