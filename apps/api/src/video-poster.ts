// 動画から表紙の画像を作る（設計書 決定記録 0057）
//
// 取得先のサイトが表紙の画像を持たない動画は、表紙の画像が無いまま
// 下書きになり、承認の画面に何も出ない。サーバーの ffmpeg で 1 コマ切り出して JPEG にする

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

/** ffmpeg が見つからない（サーバーに入っていない）。切り出せない動画とは分けて扱う */
export class FfmpegMissingError extends Error {
  constructor(command: string) {
    super(`ffmpeg が見つかりません（${command}）`);
  }
}

export interface PosterOptions {
  /** ffmpeg のコマンド（既定は PATH の ffmpeg） */
  ffmpegPath?: string;
  /** ffprobe のコマンド（既定は PATH の ffprobe） */
  ffprobePath?: string;
  /** 1 回の切り出しを待つ時間 */
  timeoutMs?: number;
}

const execFileAsync = promisify(execFile);

async function run(command: string, args: string[], timeoutMs: number): Promise<void> {
  await execFileAsync(command, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 });
}

/**
 * 動画の 1 秒目（1 秒より短い動画は最初）の 1 コマを JPEG で返す。切り出せないものは null。
 * 動画は途中から読めるようにファイルに書いてから渡す（mp4 は目次が末尾にあることがある）
 */
export async function extractPoster(
  video: Uint8Array,
  options: PosterOptions = {},
): Promise<Uint8Array | null> {
  const ffmpeg = options.ffmpegPath ?? "ffmpeg";
  const timeout = options.timeoutMs ?? 60_000;
  const dir = await mkdtemp(join(tmpdir(), "aletheia-poster-"));
  try {
    const input = join(dir, "video");
    const output = join(dir, "poster.jpg");
    await writeFile(input, video);
    for (const at of ["1", "0"]) {
      try {
        await run(
          ffmpeg,
          ["-v", "error", "-y", "-ss", at, "-i", input, "-frames:v", "1", "-q:v", "3", output],
          timeout,
        );
        const bytes = await readFile(output).catch(() => null);
        if (bytes && bytes.byteLength > 0) return new Uint8Array(bytes);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") throw new FfmpegMissingError(ffmpeg);
        // 次の位置で試す
      }
    }
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** ファイルに入っている流れ（映像・音声）。曲のジャケットなどの添えた画像は映像に数えない */
export interface StreamKinds {
  video: boolean;
  audio: boolean;
}

/**
 * ffprobe で、映像・音声の流れがあるかを調べる。調べられないもの（ffprobe が無い・読めない形式）は null。
 * 形式の名前（video/mp4 など）では映像の無い音声（m4a など）と動画を見分けられないので、中身で決める
 */
export async function probeStreams(
  media: Uint8Array,
  options: PosterOptions = {},
): Promise<StreamKinds | null> {
  const ffprobe = options.ffprobePath ?? "ffprobe";
  const dir = await mkdtemp(join(tmpdir(), "aletheia-probe-"));
  try {
    const input = join(dir, "media");
    await writeFile(input, media);
    const { stdout } = await execFileAsync(
      ffprobe,
      [
        "-v",
        "error",
        "-show_entries",
        "stream=codec_type:stream_disposition=attached_pic",
        "-of",
        "json",
        input,
      ],
      { timeout: options.timeoutMs ?? 60_000, maxBuffer: 1024 * 1024 },
    );
    const parsed = JSON.parse(stdout) as {
      streams?: { codec_type?: string; disposition?: { attached_pic?: number } }[];
    };
    const streams = parsed.streams ?? [];
    return {
      video: streams.some((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1),
      audio: streams.some((s) => s.codec_type === "audio"),
    };
  } catch {
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** 映像の無い動画を音声にするときの形式（video/mp4 → audio/mp4 など） */
export function audioMimeOf(mime: string | null | undefined): string {
  const sub = /^video\/(.+)$/i.exec(mime ?? "")?.[1]?.toLowerCase();
  if (!sub || sub === "quicktime" || sub === "x-m4v") return "audio/mp4";
  return `audio/${sub}`;
}
