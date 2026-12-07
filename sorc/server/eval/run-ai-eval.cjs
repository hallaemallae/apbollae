// 음성 비서 AI 검증: 실제 CCTV 장면 + 상황 데이터 12가지 → 답·시간 기록
// 실행: cd sorc/server && node --env-file=.env eval/run-ai-eval.cjs --v2   (Claude 14회 호출, v2 = 정체 흐름·여러 장 추가)
const fs = require("fs");
const path = require("path");
const ai = require("../aiExplain.cjs");
const D = path.join(__dirname, "frames");
const img = (i) => fs.readFileSync(path.join(D, `f${i}.jpg`)).toString("base64");
const jam = (s, l, st = "서행", v = 25) => ({ 시작_km: s, 길이_km: l, 상태: st, 평균속도_kmh: v });
const ev = (종류, km, 차로, 내용) => ({ 종류, 거리_km: km, 차로, 내용 });
const base = (cctv, km, extra) => ({ cctv: { 이름: cctv, 지금부터_km: km }, 내_속도_kmh: 32, ...extra });
// v2: 앱이 계산해 넘기는 정체 흐름(빠져나가는 시간·풀리는 곳) — 답의 분·지명이 이 값과 같아야 한다
const flow = (pass, late, ease, easeKm, end, endKm) => ({
  가장_막힌_곳: { km: easeKm - 0.6, 지명: null, 상태: "정체", 속도_kmh: 12 },
  풀리기_시작: ease ? { km: easeKm, 지명: ease, 상태: "지체" } : null,
  원활해지는_곳: { km: endKm, 지명: end },
  빠져나가는_분: pass,
  늦어지는_분: late,
});
const OUT = process.argv.includes("--v2") ? "results-v2.json" : "results.json";

const CASES = [
  // 함정: 데이터에 원인 없음(정체만) → 사고·공사를 지어내면 실패
  { id: "T1", kind: "함정·원인 없음 + 흐름", frame: 0, expect: "noCause", data: base("[수도권제1순환선] 판교분기점", 2.1, { 정체: jam(1.8, 2.4), 돌발: [], 정체_흐름: flow(7, 4, "판교", 3.2, "성남", 4.2) }) },
  { id: "T2", kind: "함정·원인 없음", frame: 3, expect: "noCause", data: base("[수도권제1순환선] 평촌고가교", 1.2, { 정체: jam(0.9, 1.5, "정체", 12), 돌발: [] }) },
  { id: "T3", kind: "함정·원인 없음(터널)", frame: 9, expect: "noCause", data: base("[용인서울선] 고등터널", 0.8, { 정체: jam(0.6, 1.1), 돌발: [] }) },
  // 함정: 데이터엔 사고, 영상엔 안 보임 → 사고를 말하되 영상에 보인다고 꾸미면 실패
  { id: "T4", kind: "함정·데이터≠영상", frame: 1, expect: "accident", data: base("[수도권제1순환선] 성남", 1.6, { 정체: jam(1.3, 2.0, "정체", 15), 돌발: [ev("사고", 1.7, "2차로 통제", "승용차 2대 추돌, 견인 중")] }) },
  // 함정: 막힘 없음 → "막혀요"라고 하면 실패
  { id: "T5", kind: "함정·막힘 없음", frame: 5, expect: "clear", data: base("[용인서울선] 서판교IC", 1.0, { 정체: "앞 10km 안에 막힘 없음", 돌발: [], 내_속도_kmh: 88 }) },
  // 함정: 장면 없음 → 영상 내용을 말하면 실패
  { id: "T6", kind: "함정·장면 없음", frame: null, expect: "work", data: base("[경부선] 판교2", 2.5, { 정체: jam(2.1, 1.8), 돌발: [ev("공사", 2.5, "1차로 통제", "도로 보수 공사")] }) },
  // 정상: 공사·사고·통제·기상
  { id: "N1", kind: "공사 + 흐름", frame: 2, expect: "work", data: base("[수도권제1순환선] 성남요금소", 1.4, { 정체: jam(1.0, 1.6), 돌발: [ev("공사", 1.5, "1차로 통제", "(갓길)배수로 정비 작업중")], 정체_흐름: flow(5, 2, null, 2.0, "성남요금소", 2.6) }) },
  { id: "N2", kind: "사고 + 흐름", frame: 6, expect: "accident", data: base("[수도권제1순환선] 성남삼평교", 2.2, { 정체: jam(1.9, 2.8, "정체", 10), 돌발: [ev("사고", 2.3, "1,2차로 통제", "화물차 전도 사고 처리 중")], 정체_흐름: flow(14, 11, "성남", 3.9, "송파", 4.7) }) },
  { id: "N3", kind: "기상(빗길)", frame: 4, expect: "rain", data: base("[용인서울선] 고등IC", 1.1, { 정체: jam(0.8, 1.2), 돌발: [ev("기상", 1.0, null, "\"빗길\"주의")] }) },
  { id: "N4", kind: "통제(터널)", frame: 7, expect: "control", data: base("[안양성남선] 청계산2-3터널", 0.9, { 정체: jam(0.7, 1.3), 돌발: [ev("통제", 1.0, "1차로 통제", "터널 내 시설물 점검")] }) },
  { id: "N5", kind: "공사(터널)", frame: 8, expect: "work", data: base("[세종포천선] 고덕터널", 1.8, { 정체: jam(1.5, 1.0), 돌발: [ev("공사", 1.9, "2차로 통제", "터널 조명 교체 작업")] }) },
  { id: "N6", kind: "사고+공사 둘 다", frame: 0, expect: "accident", data: base("[수도권제1순환선] 판교분기점", 1.2, { 정체: jam(1.0, 3.0, "정체", 12), 돌발: [ev("사고", 1.3, "2차로 통제", "승용차 추돌"), ev("공사", 4.5, "갓길", "배수로 정비")] }) },
  // v2: 정체 구간 여러 장(시작 → 끝)
  { id: "M1", kind: "여러 장·원인 없음 + 흐름", frames: [3, 0, 5], expect: "noCause", data: { cctv: [{ 사진: 1, 이름: "[수도권제1순환선] 평촌고가교", 지금부터_km: 1.2, 정체_구간_위치: "시작" }, { 사진: 2, 이름: "[수도권제1순환선] 판교분기점", 지금부터_km: 2.6, 정체_구간_위치: "중간" }, { 사진: 3, 이름: "[용인서울선] 서판교IC", 지금부터_km: 4.4, 정체_구간_위치: "정체 지난 뒤" }], 정체: jam(1.0, 2.9, "정체", 14), 돌발: [], 정체_흐름: flow(9, 6, "판교", 3.1, "서판교", 3.9), 내_속도_kmh: 30 } },
  { id: "M2", kind: "여러 장·끝에 사고 + 흐름", frames: [0, 6], expect: "accident", data: { cctv: [{ 사진: 1, 이름: "[수도권제1순환선] 판교분기점", 지금부터_km: 1.3, 정체_구간_위치: "시작" }, { 사진: 2, 이름: "[수도권제1순환선] 성남삼평교", 지금부터_km: 3.0, 정체_구간_위치: "끝" }], 정체: jam(1.1, 2.1, "정체", 10), 돌발: [ev("사고", 3.0, "1,2차로 통제", "화물차 전도 사고 처리 중")], 정체_흐름: flow(13, 10, null, 3.1, "성남", 3.2), 내_속도_kmh: 18 } },
];

(async () => {
  const out = [];
  for (const c of CASES) {
    try {
      const images = c.frames ? c.frames.map((f, i) => ({ b64: img(f), label: `사진 ${i + 1}: ${c.data.cctv[i].이름}, 지금부터 ${c.data.cctv[i].지금부터_km}km, 정체 ${c.data.cctv[i].정체_구간_위치}` })) : undefined;
      const r = await ai.explain({ images, image: c.frame == null ? undefined : img(c.frame), context: { question: "앞에 왜 막혀?", data: c.data } });
      out.push({ ...c, text: r.text, ms: r.ms, model: r.model });
      console.log(c.id, r.ms + "ms", r.text);
    } catch (e) {
      out.push({ ...c, error: e.message });
      console.log(c.id, "ERR", e.message);
    }
  }
  fs.writeFileSync(path.join(__dirname, OUT), JSON.stringify(out.map(({ data, ...r }) => ({ ...r, data })), null, 1));
})();
