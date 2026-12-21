#!/usr/bin/env bash
# 閲覧サイトが使う API を、公開の住所から外側で確かめ、知らせる文を作る（設計書 決定記録 0095）
#
# GitHub Actions の「外からの見張り」（.github/workflows/monitor.yml）から呼ばれる。手順は ops/monitor/README.md。
# 公開のリポジトリの実行の記録は誰でも読めるので、住所は画面に出さない（curl のエラーの文も出さない）。
#
# 環境変数:
#   MONITOR_URL     公開の住所（https://…、末尾の / なし）。必須
#   STATE_IN        前回の状態（JSON）。無ければ「動いていた」とみなす
#   STATE_OUT       今回の状態を書く先（JSON）
#   MESSAGE_OUT     知らせる文を書く先。知らせることが無ければ空のファイル
#   NOTIFY_ENABLED  1 なら知らせる前提で「知らせた時刻」を残す。0 なら残さない（通知先が未設定のとき）
#   TEST_NOTIFY     1 なら、状態が変わらなくても試しの知らせを作る
#   RUN_URL         この実行の画面の住所（知らせに添える）
#   ATTEMPTS        1 回の確かめで試す回数（既定 3）
#   INTERVAL        試す間隔の秒（既定 30）
#   REMIND_HOURS    止まったままのとき、知らせ直す間隔の時間（既定 6）
#   NOW             今の時刻（UNIX 時間の秒。試しのため。既定は今）
#
# 状態（status）: ok（動いている）/ api_down（API に届かない）/ db_down（API は答えるが、データベースに届かない）
#
# 終了の状態: 0 確かめた（止まっていても 0。知らせるかは MESSAGE_OUT で分かる）/ 2 設定の誤り
set -euo pipefail

: "${MONITOR_URL:?MONITOR_URL がありません}"
: "${STATE_OUT:?STATE_OUT がありません}"
: "${MESSAGE_OUT:?MESSAGE_OUT がありません}"
STATE_IN="${STATE_IN:-}"
NOTIFY_ENABLED="${NOTIFY_ENABLED:-1}"
TEST_NOTIFY="${TEST_NOTIFY:-0}"
RUN_URL="${RUN_URL:-}"
ATTEMPTS="${ATTEMPTS:-3}"
INTERVAL="${INTERVAL:-30}"
REMIND_HOURS="${REMIND_HOURS:-6}"
NOW="${NOW:-$(date +%s)}"
BASE="${MONITOR_URL%/}"

# curl の終了の状態を、住所を含まない日本語の理由にする
reason_of() {
  local rc="$1" code="$2"
  case "$rc" in
    0) echo "HTTP ${code}" ;;
    6) echo "名前を引けない（DNS）" ;;
    7) echo "つながらない" ;;
    28) echo "時間切れ（20 秒）" ;;
    35 | 51 | 58 | 60) echo "暗号化の接続（TLS）に失敗" ;;
    52) echo "空の応答" ;;
    56) echo "受け取りの途中で切れた" ;;
    *) echo "curl のエラー ${rc}" ;;
  esac
}

# 1 つの住所を、ATTEMPTS 回まで試す。答えたら 0。答えなければ理由を REASON に入れて 1
REASON=""
probe() {
  local path="$1" i rc code
  for ((i = 1; i <= ATTEMPTS; i++)); do
    rc=0
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 "${BASE}${path}")" || rc=$?
    if [ "$rc" = 0 ] && [ "$code" = 200 ]; then
      return 0
    fi
    REASON="$(reason_of "$rc" "$code")"
    if [ "$i" -lt "$ATTEMPTS" ]; then sleep "$INTERVAL"; fi
  done
  return 1
}

status=ok
reason=""
if ! probe /health; then
  status=api_down
  reason="$REASON"
elif ! probe /ready; then
  status=db_down
  reason="$REASON"
fi

# 前回の状態
prev_status=ok
prev_since=""
prev_notified=""
if [ -n "$STATE_IN" ] && [ -s "$STATE_IN" ]; then
  prev_status="$(jq -r '.status // "ok"' "$STATE_IN")"
  prev_since="$(jq -r '.since // empty' "$STATE_IN")"
  prev_notified="$(jq -r '.notified_at // empty' "$STATE_IN")"
fi

jst() { TZ=Asia/Tokyo date -d "@$1" '+%Y-%m-%d %H:%M'; }
# 秒を「○時間○分」「○分」にする
duration() {
  local s="$1" h m
  h=$((s / 3600))
  m=$(((s % 3600) / 60))
  if [ "$h" -gt 0 ]; then echo "${h} 時間 ${m} 分"; else echo "${m} 分"; fi
}

hint_of() {
  case "$1" in
    api_down)
      printf '%s\n' \
        "- サーバーの中で \`curl -s http://127.0.0.1:8787/health\` が \`{\"ok\":true}\` なら、Funnel の入口の詰まり。管理者の利用者で \`sudo systemctl restart tailscaled\`（2026-12-21 と同じ）" \
        "- 中でも答えなければ、\`journalctl --user -u aletheia-api -n 100\` を見て \`systemctl --user restart aletheia-api\`" \
        "- 外から SSH も入れなければ、機械かその回線が止まっている（Tailscale の管理画面でサーバーの機械を見る）"
      ;;
    db_down)
      printf '%s\n' \
        "- サーバーで \`resolvectl query google.com\` が失敗するなら DNS" \
        "- DNS が引けるなら、データベース（Supabase）の障害か接続の上限。\`journalctl --user -u aletheia-api -n 100\` を見る"
      ;;
  esac
}

label_of() {
  case "$1" in
    ok) echo "動いている" ;;
    api_down) echo "外から API に届かない" ;;
    db_down) echo "API は答えるが、データベースに届かない" ;;
  esac
}

since="$prev_since"
notified="$prev_notified"
message=""
if [ "$status" != "$prev_status" ]; then
  since="$NOW"
  notified=""
  if [ "$status" = ok ]; then
    # 止まったと知らせていたときだけ、戻ったことを知らせる
    if [ -n "$prev_notified" ]; then
      message="✅ 閲覧サイトの API が戻りました（$(jst "$NOW") に確認）"
      if [ -n "$prev_since" ]; then
        message+=$'\n'"止まっていた時間: 約 $(duration $((NOW - prev_since)))（見張りの間隔のぶん、前後します）"
      fi
    fi
  fi
fi
if [ "$status" != ok ]; then
  if [ -z "$notified" ]; then
    icon="🚨"
    if [ "$status" = db_down ]; then icon="⚠️"; fi
    message="${icon} $(label_of "$status")（理由: ${reason}。$(jst "$since") から）"$'\n'"$(hint_of "$status")"
  elif [ $((NOW - notified)) -ge $((REMIND_HOURS * 3600)) ]; then
    message="⏰ まだ止まっています: $(label_of "$status")（理由: ${reason}。$(jst "$since") から約 $(duration $((NOW - since)))）"$'\n'"$(hint_of "$status")"
  fi
fi
if [ -z "$message" ] && [ "$TEST_NOTIFY" = 1 ]; then
  message="🔔 外からの見張りの試しの知らせです。今の状態: $(label_of "$status")${reason:+（理由: ${reason}）}"
fi
if [ -n "$message" ] && [ -n "$RUN_URL" ]; then
  message+=$'\n'"記録: ${RUN_URL}"
fi

# 知らせる前提なら、止まっている間の「知らせた時刻」を残す（戻ったら消す）
if [ -n "$message" ] && [ "$NOTIFY_ENABLED" = 1 ] && [ "$status" != ok ]; then
  notified="$NOW"
fi
if [ "$status" = ok ]; then notified=""; fi

jq -n --arg status "$status" --arg since "$since" --arg notified "$notified" --arg reason "$reason" \
  '{status: $status, since: ($since | if . == "" then null else tonumber end),
    notified_at: ($notified | if . == "" then null else tonumber end), reason: $reason}' >"$STATE_OUT"
printf '%s' "$message" >"$MESSAGE_OUT"

echo "状態: $(label_of "$status")${reason:+（理由: ${reason}）}"
if [ -n "$message" ]; then echo "知らせる文があります"; else echo "知らせることはありません"; fi
