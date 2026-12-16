-- 投稿の有料・無料は、情報源の既定と違うときだけ持つ（設計書 データモデル 1 章）
--
-- これまでは、取り込みの経路が下書きに付けた値を、情報源と同じでも承認で投稿に固定していた。
-- 固定した投稿は、後から情報源の有料・無料を直しても従わない（無料と思っていた媒体が有料だったときに、
-- 公開用の書き出しに残り続ける）。情報源と同じ値を外し、情報源に従うようにする。
-- 公開用の書き出し（coalesce(p.availability, c.availability)）の結果は変わらない。
-- 以後は承認・編集のときに、情報源と同じ値を持たない（@aletheia/intake の postAvailability）。

update public.posts p
set availability = null
from public.channels c
where c.id = p.channel_id
  and p.availability = c.availability;
