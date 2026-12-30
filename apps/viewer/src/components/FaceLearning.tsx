// 顔認識の「精度」に出す、確かめた結果でどれだけ良くなったか（設計書 決定記録 0100）。
// ワーカーが毎朝、確かめた顔をお手本（参照。見比べる顔）に足して試し、お手本に使っていない顔で比べた数を出す
import { useApp } from "../context.tsx";
import { formatInstant } from "../format.ts";
import type { FaceLearningRun, FaceStage } from "../source/types.ts";
import { useLoad } from "../use-load.ts";

/** 今使っているお手本（切り替えたなら試したもの、切り替えなければ試す前のもの） */
export function inUse(run: FaceLearningRun): FaceStage {
  return run.adopted ? "candidate" : "current";
}

/** 写っていると分かっている人のうち、候補に出せた割合（測っていなければ null） */
function foundRate(run: FaceLearningRun, stage: FaceStage): string | null {
  if (run.taggedPeople === 0) return null;
  return `${Math.round((run.results[stage].found / run.taggedPeople) * 100)}%`;
}

/** 公式の写真だけのときと、今のお手本を、同じ顔・画像で比べた文 */
export function learningSummary(run: FaceLearningRun): string[] {
  const before = run.results.official;
  const now = run.results[inUse(run)];
  const found = foundRate(run, inUse(run));
  return [
    ...(found
      ? [`写っていると分かっている人を候補に出せた割合: ${foundRate(run, "official")} → ${found}`]
      : []),
    `候補に出した人が間違っていた顔: ${before.wrong} 件 → ${now.wrong} 件`,
  ];
}

/** 次にいつ試すか。judged は確かめた顔の今の数 */
export function learningNext(run: FaceLearningRun, judged: number): string {
  const left = run.nextAfter - (judged - run.judged);
  return left > 0 ? `あと ${left} 件確かめると、次の朝にまた試します。` : "次の朝にまた試します。";
}

function ScoreCell({ run, stage }: { run: FaceLearningRun; stage: FaceStage }) {
  const score = run.results[stage];
  return (
    <td>
      {foundRate(run, stage) ?? "—"} / {score.wrong}
    </td>
  );
}

function RunsTable({ runs }: { runs: FaceLearningRun[] }) {
  return (
    <>
      <p className="quiet">
        数は「写っている人を出せた割合 / 間違っていた顔の件数」。同じ行の 3
        つは同じ顔・画像で比べています。行が違うと比べたものも違うので、上下の行は比べられません。
      </p>
      <div className="face-table-scroll">
        <table className="works-table face-stats" aria-label="試した結果">
          <thead>
            <tr>
              <th scope="col">試した日時</th>
              <th scope="col">公式の写真だけ</th>
              <th scope="col">試す前</th>
              <th scope="col">試したもの</th>
              <th scope="col">結果</th>
            </tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <th scope="row">{formatInstant(r.triedAt)}</th>
                <ScoreCell run={r} stage="official" />
                <ScoreCell run={r} stage="current" />
                <ScoreCell run={r} stage="candidate" />
                <td>{r.adopted ? "切り替えた" : "そのまま"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function PeopleTable({ run }: { run: FaceLearningRun }) {
  if (run.people.length === 0) return null;
  const now = inUse(run);
  return (
    <>
      <p className="quiet">最後に試したときの、人ごとの内訳（公式の写真だけ → 今）。</p>
      <div className="face-table-scroll">
        <table className="works-table face-stats" aria-label="人ごとのお手本と結果">
          <thead>
            <tr>
              <th scope="col">人</th>
              <th scope="col">足したお手本</th>
              <th scope="col">「違う」の見本</th>
              <th scope="col">写っている画像</th>
              <th scope="col">そのうち出せた</th>
              <th scope="col">この人と間違えた</th>
            </tr>
          </thead>
          <tbody>
            {run.people.map((p) => (
              <tr key={p.label}>
                <th scope="row">{p.label}</th>
                <td>{p.references}</td>
                <td>{p.negatives}</td>
                <td>{p.tagged}</td>
                <td>
                  {p.found.official} → {p.found[now]}
                </td>
                <td>
                  {p.wrong.official} → {p.wrong[now]}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export function FaceLearning() {
  const { source } = useApp();
  const [loaded] = useLoad(() => source.faceLearning?.() ?? Promise.resolve(null), [source]);
  if (loaded.status === "loading") return <p className="quiet">読み込んでいます</p>;
  if (loaded.status === "error") {
    return (
      <p className="error" role="alert">
        どれだけ良くなったかを読めませんでした: {loaded.error.message}
      </p>
    );
  }
  if (!loaded.data) return null; // API が古い
  const { judged, runs } = loaded.data;
  const latest = runs[0];
  return (
    <section aria-labelledby="face-learning">
      <h2 className="section-title" id="face-learning">
        確かめた結果で、どれだけ良くなったか
      </h2>
      {latest ? (
        <>
          <ul className="face-learning-summary">
            {learningSummary(latest).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <p className="quiet">
            公式の写真だけのときと、今のお手本を比べた数です（{formatInstant(latest.triedAt)}
            。お手本に使っていない、確かめた顔 {latest.holdoutFaces}{" "}
            件と、人が付けた「写っている人」 {latest.taggedPeople} 件で比べました）。
            {learningNext(latest, judged)}
          </p>
          <RunsTable runs={runs} />
          <PeopleTable run={latest} />
        </>
      ) : (
        <p className="empty">
          まだ試していません。毎朝の処理で、確かめた顔をお手本（見比べる顔）に足して試し、結果をここに出します。
        </p>
      )}
    </section>
  );
}
