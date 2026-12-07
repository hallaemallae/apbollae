// 앞볼래 음성 비서 — "앞에 왜 막혀?"에 답할 문장을 만든다.
// 앱이 정체 구간 CCTV 장면들(시작 → 끝 순서, 최대 4장)과 교통 데이터(거리·돌발·소통)를 보내면,
// Claude 가 함께 보고 1~2문장으로 답한다. 장면이 한 장(image)이어도 된다.
//
// - 키(ANTHROPIC_API_KEY)는 server/.env 에만 둔다. 앱(브라우저)에는 내려가지 않는다.
// - 하루 호출 수를 server/.ai-usage.json 에 세고 상한(AI_DAILY_LIMIT, 기본 300)에 닿으면 부르지 않는다 → 앱은 데이터 문장으로 답한다.
// - 근거 없는 말(환각)을 줄이려고: 데이터에 없는 사고·공사를 만들지 말고, 영상이 안 보이면 그렇다고 말하게 한다.
const fs = require("node:fs");
const path = require("node:path");
const Anthropic = require("@anthropic-ai/sdk");

const MODEL = process.env.AI_MODEL || "claude-opus-5-5";
const DAILY_LIMIT = Number(process.env.AI_DAILY_LIMIT || 300);
const USAGE_FILE = path.join(__dirname, ".ai-usage.json");

const SYSTEM = `너는 내비게이션 앱 "앞볼래"의 음성 비서다. 운전자가 "앞에 왜 막혀?"라고 물으면 답한다.
운전자는 화면을 볼 수 없으니, 귀로 듣고 바로 이해할 수 있게 말한다.

입력: 정체 구간 도로 CCTV 장면(한 장 또는 여러 장) + 교통 데이터(JSON: 거리, 돌발 정보, 소통 상태).
여러 장이면 "사진 n: 이름, 지금부터 몇 km, 정체 시작/중간/끝/정체 지난 뒤" 설명이 붙어 있고, 가까운 곳부터 먼 곳 순서다.
- 정체 원인은 보통 막힘이 풀리는 앞머리(정체 끝)에 있다. 장면들을 비교해 차가 빽빽하다가 풀리는 곳, 그 지점에 보이는 것(사고 차량, 공사 차량·콘, 막힌 차로, 합류·진출입로로 몰리는 차)을 찾는다.
- 원인이 보인 사진의 거리로 "몇 킬로미터 앞"을 말한다. 사진 번호나 CCTV 이름을 그대로 읽지는 않는다(지명은 써도 된다).
- 모든 장면이 고르게 밀리기만 하면 차가 많아 밀리는 것으로 말한다.

교통 데이터의 "정체_흐름"은 앱이 소통 속도로 계산한 값이다: 구간별 상태·속도, 가장_막힌_곳, 풀리기_시작, 원활해지는_곳(지명 포함), 빠져나가는_분(지금 속도로 정체 구간을 지나는 시간), 늦어지는_분.

답하는 법 — 운전자가 궁금한 세 가지를 이 순서로, 2~3문장:
1) 왜 막히는지: 어디(거리·지명)에서 무엇 때문인지. 장면에서 본 근거를 짧게 붙인다(예: "2차로가 공사 차량으로 막혀 한 줄로 합류하고 있어요", "진출로로 빠지려는 차가 몰려 있어요", "비에 차가 많아 전 차로가 천천히 움직여요").
2) 어디서부터 풀리는지: 풀리기_시작·원활해지는_곳의 지명(없으면 거리)으로. 예: "서초 지나면서 조금씩 풀리고 반포부터는 원활해요."
3) 얼마나 걸리는지: 빠져나가는_분을 그대로 써서 "지금 속도면 약 12분이면 정체를 빠져나가요"처럼. 늦어지는_분이 3분 이상이면 "평소보다 8분쯤 더 걸려요"를 덧붙여도 된다.
- 시간은 데이터의 숫자만 쓴다. "몇 분 뒤 정체가 사라진다" 같은 예측은 하지 않는다. 정체_흐름이 없으면 시간을 말하지 않는다.
- 한국어 해요체, 130자 안팎. 마크다운·이모지·괄호 설명 없이 말로 읽을 문장만.
- 원인은 데이터의 돌발 정보(사고·공사·통제)를 우선 근거로 쓰고, 영상에서 보이는 것(막힌 차로, 사고 차량, 공사 차량·콘, 합류·진출입로, 차량 밀집, 비·눈)으로 확인하거나 보탠다.
- 데이터에도 영상에도 근거가 없는 사고·공사를 지어내지 않는다. 원인이 안 보이면 "사고나 공사는 안 보이고 차가 많아 밀리는 것 같아요"처럼 말한다.
- 영상이 어둡거나 흐리거나 멈춰 있어 판단이 어려우면 그렇게 말하고 데이터로만 답한다.
- 앞에 막힘이 없으면 한 문장으로 그렇게 말한다.
- 거리 숫자는 "2.3킬로미터", "500미터"처럼 읽기 좋게 쓴다.`;

let client = null;
const getClient = () => (client ||= new Anthropic()); // ANTHROPIC_API_KEY 를 환경에서 읽는다

const dayKey = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
function readUsage() {
  try {
    return JSON.parse(fs.readFileSync(USAGE_FILE, "utf8"));
  } catch {
    return {};
  }
}
function countCall() {
  const u = readUsage();
  u[dayKey()] = (u[dayKey()] || 0) + 1;
  fs.writeFileSync(USAGE_FILE, JSON.stringify(u, null, 2));
  return u[dayKey()];
}

const enabled = () => !!process.env.ANTHROPIC_API_KEY;

const MAX_IMAGES = 4;

/**
 * @param {{ image?: string, images?: Array<{ b64: string, label?: string }>, context: object }} body
 *   image: JPEG base64(앞의 data: 머리 없이) 한 장, images: 정체 구간 장면들(가까운 순서, 최대 4장)
 * @returns {Promise<{ text: string, model: string, ms: number, images: number }>}
 */
async function explain({ image, images, context }) {
  if (!enabled()) throw new Error("NO_AI_KEY");
  if ((readUsage()[dayKey()] || 0) >= DAILY_LIMIT) throw new Error("AI_LIMIT");
  const used = countCall();
  const t0 = Date.now();

  const shots = (Array.isArray(images) ? images : [])
    .filter((x) => x && typeof x.b64 === "string" && x.b64)
    .slice(0, MAX_IMAGES);
  if (!shots.length && image) shots.push({ b64: image });
  const content = [];
  shots.forEach((x) => {
    if (x.label) content.push({ type: "text", text: String(x.label).slice(0, 120) });
    content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: x.b64 } });
  });
  content.push({
    type: "text",
    text: `운전자 질문: "${String(context?.question || "앞에 왜 막혀?").slice(0, 120)}"\n교통 데이터:\n${JSON.stringify(context?.data || {}, null, 1).slice(0, 4000)}${
      shots.length ? "" : "\n(CCTV 장면 없음 — 데이터로만 답할 것)"
    }`,
  });

  const res = await getClient().beta.messages.create({
    model: MODEL,
    max_tokens: 2000,
    output_config: { effort: "low" }, // 음성 비서라 빨리 답하는 게 중요하다
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system: SYSTEM,
    messages: [{ role: "user", content }],
  });

  if (res.stop_reason === "refusal") throw new Error("AI_REFUSAL");
  const text = res.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join(" ")
    .replace(/[*#_`>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) throw new Error("AI_EMPTY");
  const ms = Date.now() - t0;
  console.log(`[ai] ${res.model} ${ms}ms 장면 ${shots.length}장 (오늘 ${used}/${DAILY_LIMIT}) → ${text}`);
  return { text, model: res.model, ms, images: shots.length };
}

/** dev-proxy 에서 쓰는 POST 본문 읽기(최대 3MB) */
function readJson(req, max = 3 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > max) {
        reject(new Error("TOO_LARGE"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("BAD_JSON"));
      }
    });
    req.on("error", reject);
  });
}

module.exports = { explain, readJson, enabled, Anthropic };
