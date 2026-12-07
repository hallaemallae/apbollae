// src/utils/voiceAsk.js — 음성 비서("앞에 왜 막혀?")에 쓰는 순수 함수·브라우저 음성 도우미.
//  1) 듣기: 브라우저 음성 인식(Web Speech API, ko-KR) — 안드로이드 크롬에서 동작, https 필요
//  2) 대상 고르기: 정체 시작부터 끝난 직후까지 경로 위 CCTV 여러 대(pickJamCams), 정체가 없으면 앞 CCTV 한 대
//  3) 장면 캡처: 재생 중인 <video> 들에서 한 장면씩 → JPEG base64(AI 에 함께 보냄)
//  4) 말하기: 브라우저 음성 합성(ko-KR)
//  AI 가 안 될 때(키 없음·한도·오류)는 데이터만으로 만든 문장(fallbackAnswer)으로 답한다.
import { locate, TRAFFIC_LABEL } from "./routeFilter";
import { directionFromName, formatDistance } from "./aheadFilter";
import { EVENT_LABEL } from "../mock/events";
import { trafficBands } from "./situation";

const ON_ROUTE_KM = 0.25;

const dist = (km) => {
  const d = formatDistance(Math.max(0, km));
  return `${d.value}${d.unit}`;
};

/** 듣고 읽기 좋게: 2.3km → 2.3킬로미터, 500m → 500미터, 가운뎃점·대시 → 쉼표 */
export function forSpeech(text = "") {
  return String(text)
    .replace(/(\d)\s*km\/h/g, "$1킬로미터")
    .replace(/(\d)\s*km/g, "$1킬로미터")
    .replace(/(\d)\s*m\b/g, "$1미터")
    .replace(/\s*[·—–]\s*/g, ", ")
    .trim();
}

/**
 * "왜 막히는지" 볼 지점과 CCTV.
 * @returns {{ cctv, km, why: "event"|"jam"|"ahead"|null }}
 *   km: 지금부터 그 CCTV 까지 경로 거리(모르면 직선거리)
 */
export function pickCauseTarget({ cctvs, traffic, jam, events, direction, ahead = [] }) {
  const ev = events?.[0] || null;
  let targetKm = null;
  let why = null;
  if (ev && jam && ev.km >= jam.startKm - 0.3 && ev.km <= jam.startKm + jam.lengthKm + 0.5) {
    targetKm = ev.km;
    why = "event";
  } else if (jam) {
    // 막힘이 시작되는 곳에서 조금 들어간 지점 — 원인이 보일 가능성이 큰 곳
    targetKm = jam.startKm + Math.min(0.5, jam.lengthKm / 2);
    why = "jam";
  } else if (ev) {
    targetKm = ev.km;
    why = "event";
  }

  if (targetKm != null && traffic?.route) {
    let best = null;
    const seen = new Set();
    cctvs.forEach((c) => {
      if (!c || seen.has(c.id)) return;
      seen.add(c.id);
      const at = locate(traffic.route, c);
      if (at.offKm > ON_ROUTE_KM) return;
      const km = at.s - traffic.s0;
      if (km <= 0 || km < targetKm - 1 || km > targetKm + 1.5) return;
      const nameDir = directionFromName(c.name);
      if (direction && nameDir && nameDir !== direction) return; // 반대 방향 CCTV
      const score = Math.abs(km - targetKm);
      if (!best || score < best.score) best = { cctv: c, km, score };
    });
    if (best) return { cctv: best.cctv, km: best.km, why };
  }
  // 정체 근처 CCTV 가 없으면 바로 앞 CCTV 라도
  const first = ahead[0];
  if (first) return { cctv: first, km: first.liveKm ?? first.km ?? null, why: why ? why : "ahead" };
  return { cctv: null, km: targetKm, why };
}

/**
 * 정체 구간 전체를 훑어볼 CCTV 들 — 막힘이 시작되는 곳부터 끝난 직후까지, 경로 위 같은 방향 CCTV 를 거리순으로.
 * 원인(사고·공사·차로 줄어듦·합류)은 막힘이 풀리는 앞머리에 있는 경우가 많아서 끝 쪽(끝 + 1.5km)까지 본다.
 * max 대보다 많으면 시작·끝은 꼭 넣고 가운데는 고르게, 돌발 지점에 가장 가까운 CCTV 도 꼭 넣는다.
 * @returns {Array<{ cctv, km, where: "시작"|"중간"|"끝"|"정체 지난 뒤" }>}  정체가 없거나 CCTV 가 없으면 []
 */
export function pickJamCams({ cctvs, traffic, jam, events, direction }, max = 4) {
  if (!jam || !traffic?.route) return [];
  const startKm = jam.startKm;
  const endKm = jam.startKm + jam.lengthKm;
  const all = onRouteCams(cctvs, traffic, direction).filter((x) => x.km >= startKm - 0.3 && x.km <= endKm + 1.5);
  // 300m 안에 붙어 있는 CCTV 는 거의 같은 장면이라 앞의 것 하나만
  const spaced = all.filter((x, i) => i === 0 || x.km - all[i - 1].km >= 0.3);

  let picked = spaced;
  if (spaced.length > max) {
    const keep = new Set([0, spaced.length - 1]);
    const ev = (events || []).find((e) => e.km >= startKm - 0.3 && e.km <= endKm + 0.5);
    if (ev) {
      let bi = 0;
      spaced.forEach((x, i) => {
        if (Math.abs(x.km - ev.km) < Math.abs(spaced[bi].km - ev.km)) bi = i;
      });
      keep.add(bi);
    }
    for (let k = 1; keep.size < max && k < max; k += 1) keep.add(Math.round((k * (spaced.length - 1)) / (max - 1)));
    for (let i = 0; keep.size < max && i < spaced.length; i += 1) keep.add(i);
    picked = [...keep].sort((a, b) => a - b).slice(0, max).map((i) => spaced[i]);
  }
  return picked.map((x) => ({
    ...x,
    where: x.km > endKm + 0.2 ? "정체 지난 뒤" : x.km < startKm + Math.min(0.6, jam.lengthKm / 3) ? "시작" : x.km > endKm - Math.min(0.6, jam.lengthKm / 3) ? "끝" : "중간",
  }));
}

/** 정체 구간 CCTV 들 중 화면에 띄울 한 대 — 돌발 근처, 없으면 정체 끝(원인이 보일 가능성이 큰 곳) */
export function mainOf(cams, events) {
  if (!cams.length) return null;
  const ev = events?.[0];
  if (ev) {
    const near = cams.reduce((b, x) => (Math.abs(x.km - ev.km) < Math.abs(b.km - ev.km) ? x : b));
    if (Math.abs(near.km - ev.km) <= 1.5) return near;
  }
  const inJam = cams.filter((x) => x.where !== "정체 지난 뒤");
  return (inJam.length ? inJam : cams)[(inJam.length ? inJam : cams).length - 1];
}

// 막힌 구간을 지날 때 속도를 모르면 쓰는 값(km/h)
const STATE_SPEED = { slow: 40, delay: 25, jam: 10, blocked: 5 };
const MILD = { blocked: 0, jam: 1, delay: 2, slow: 3, smooth: 4, unknown: 4 };

/** "[경부선] 서초" → "서초" (지명만) */
const placeOf = (name = "") => String(name).replace(/^\[[^\]]*\]\s*/, "").replace(/\(.*?\)/g, "").trim();

/** km 근처(±maxKm) 경로 위 CCTV 지명 — 운전자에게 "어디서" 를 말할 때 */
function placeNear(onRoute, km, maxKm = 1.2) {
  let best = null;
  onRoute.forEach((x) => {
    const d = Math.abs(x.km - km);
    if (d <= maxKm && (!best || d < best.d)) best = { d, name: placeOf(x.cctv.name) };
  });
  return best?.name || null;
}

/** 경로 위 같은 방향 CCTV 들(가까운 순) [{ cctv, km }] */
function onRouteCams(cctvs, traffic, direction) {
  const out = [];
  const seen = new Set();
  (cctvs || []).forEach((c) => {
    if (!c || seen.has(c.id)) return;
    seen.add(c.id);
    const at = locate(traffic.route, c);
    if (at.offKm > ON_ROUTE_KM) return;
    const km = at.s - traffic.s0;
    if (km <= 0) return;
    const nameDir = directionFromName(c.name);
    if (direction && nameDir && nameDir !== direction) return;
    out.push({ cctv: c, km });
  });
  return out.sort((a, b) => a.km - b.km);
}

/**
 * 정체 구간의 흐름 — 앱이 소통 데이터로 계산해서 AI 에 넘긴다(AI 가 시간을 짐작하지 않게).
 * @returns {{ 구간들, 가장_막힌_곳, 풀리기_시작, 원활해지는_곳, 빠져나가는_분, 늦어지는_분 } | null}
 */
export function jamFlow({ traffic, jam, cctvs, direction }) {
  if (!jam || !traffic?.route) return null;
  const startKm = jam.startKm;
  const endKm = jam.startKm + jam.lengthKm;
  const onRoute = onRouteCams(cctvs, traffic, direction);
  const r1 = (v) => Math.round(v * 10) / 10;
  const bands = trafficBands(traffic, endKm + 2).filter((b) => b.toKm > startKm - 0.01 && b.fromKm < endKm + 2 && b.toKm - b.fromKm >= 0.05);
  const inJam = bands.filter((b) => b.fromKm < endKm - 0.01);

  let passMin = 0;
  let freeMin = 0;
  inJam.forEach((b) => {
    const len = Math.min(b.toKm, endKm) - Math.max(b.fromKm, startKm);
    if (len <= 0) return;
    const free = /고속|선$|JC|IC/.test(b.name) ? 90 : /대로|도시고속|순환/.test(b.name) ? 60 : 45;
    const v = b.speed && b.speed > 0 ? Math.min(b.speed, free) : STATE_SPEED[b.state] || 30;
    passMin += (len / v) * 60;
    freeMin += (len / free) * 60;
  });

  // 가장 막힌 곳 = 가장 느린(심한) 구간, 풀리기 시작 = 그 뒤로 처음 덜 막히는 구간
  let worstI = 0;
  inJam.forEach((b, i) => {
    const w = inJam[worstI];
    if (MILD[b.state] < MILD[w.state] || (MILD[b.state] === MILD[w.state] && (b.speed ?? 99) < (w.speed ?? 99))) worstI = i;
  });
  const worst = inJam[worstI];
  const easing = inJam.slice(worstI + 1).find((b) => MILD[b.state] > MILD[worst?.state] || (b.speed ?? 0) > (worst?.speed ?? 0) + 5);

  return {
    구간들: bands.slice(0, 8).map((b) => ({
      구간_km: `${r1(Math.max(b.fromKm, 0))}~${r1(b.toKm)}`,
      상태: TRAFFIC_LABEL[b.state] || b.state,
      속도_kmh: b.speed ?? null,
    })),
    가장_막힌_곳: worst ? { km: r1((Math.max(worst.fromKm, startKm) + Math.min(worst.toKm, endKm)) / 2), 지명: placeNear(onRoute, (worst.fromKm + worst.toKm) / 2), 상태: TRAFFIC_LABEL[worst.state], 속도_kmh: worst.speed ?? null } : null,
    풀리기_시작: easing ? { km: r1(easing.fromKm), 지명: placeNear(onRoute, easing.fromKm), 상태: TRAFFIC_LABEL[easing.state] } : null,
    원활해지는_곳: { km: r1(endKm), 지명: placeNear(onRoute, endKm, 1.5) },
    빠져나가는_분: Math.max(1, Math.round(passMin)),
    늦어지는_분: Math.max(0, Math.round(passMin - freeMin)),
  };
}

/** AI 에 함께 보낼 교통 데이터(짧게). cams: 장면을 보낸 CCTV 들(보낸 순서 = 사진 순서) */
export function buildContext({ target, cams, jam, flow, events, summary, speed, destination, road }) {
  return {
    정체_흐름: flow || null,
    cctv:
      cams && cams.length
        ? cams.map((x, i) => ({ 사진: i + 1, 이름: x.cctv.name, 지금부터_km: Math.round(x.km * 10) / 10, 정체_구간_위치: x.where }))
        : target?.cctv
          ? { 이름: target.cctv.name, 지금부터_km: target.km != null ? Math.round(target.km * 10) / 10 : null }
          : null,
    정체: jam
      ? {
          시작_km: Math.round(jam.startKm * 10) / 10,
          길이_km: Math.round(jam.lengthKm * 10) / 10,
          끝_km: Math.round((jam.startKm + jam.lengthKm) * 10) / 10,
          상태: TRAFFIC_LABEL[jam.state] || jam.state,
          평균속도_kmh: jam.speed ?? null,
        }
      : "앞 10km 안에 막힘 없음",
    돌발: (events || []).slice(0, 3).map((e) => ({
      종류: e.label || EVENT_LABEL[e.type] || e.type,
      거리_km: Math.round(e.km * 10) / 10,
      차로: e.lanes || null,
      내용: e.message ? String(e.message).slice(0, 120) : null,
    })),
    앱_요약: summary ? `${summary.title}${summary.sub ? ` / ${summary.sub}` : ""}` : null,
    내_속도_kmh: speed != null ? Math.round(speed) : null,
    도로: road || null,
    목적지: destination || null,
  };
}

/** AI 없이 데이터만으로 하는 답 */
export function fallbackAnswer(summary, flow = null) {
  if (!summary || summary.tone === "unknown") return "앞쪽 교통 정보를 아직 받지 못했어요. 잠시 뒤에 다시 물어봐 주세요.";
  if (summary.tone === "clear") return "앞 10킬로미터 안에는 막히는 곳이 없어요.";
  const base = `${summary.title}이에요. ${summary.sub || ""}`.replace(/이에요\. ?$/, "이에요.");
  if (!flow) return forSpeech(base);
  const at = flow.원활해지는_곳?.지명 ? `${flow.원활해지는_곳.지명} 지나서` : `${flow.원활해지는_곳.km}km 앞에서`;
  return forSpeech(`${base} ${at} 풀리고, 지금 속도면 약 ${flow.빠져나가는_분}분이면 빠져나가요.`);
}

/** 질문 전에 바로 하는 말(AI 를 기다리는 몇 초를 채운다) */
export function preface(target, cams = [], jam = null) {
  if (cams.length > 1) {
    const from = jam ? (jam.startKm < 0.1 ? "지금부터" : `${dist(jam.startKm)} 앞부터`) : "앞";
    return forSpeech(`네, ${from} 이어지는 정체 구간 CCTV ${cams.length}곳을 확인해 볼게요.`);
  }
  if (!target?.cctv) return "네, 앞 상황을 확인해 볼게요.";
  const where = target.km != null ? `${dist(target.km)} 앞` : "앞";
  return forSpeech(target.why === "ahead" ? `네, ${where} CCTV를 확인해 볼게요.` : `네, ${where} 정체 구간 CCTV를 확인해 볼게요.`);
}

// ── 브라우저 음성 ──

export const canListen = () => typeof window !== "undefined" && !!(window.SpeechRecognition || window.webkitSpeechRecognition);
export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window;

/**
 * 한 번 듣는다. 반환: { promise: Promise<string>, stop() }  — 못 알아들으면 "" 로 끝난다.
 */
export function listenOnce({ timeoutMs = 7000 } = {}) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const rec = new SR();
  rec.lang = "ko-KR";
  rec.interimResults = false;
  rec.maxAlternatives = 1;
  rec.continuous = false;
  let finish;
  const promise = new Promise((resolve) => {
    let text = "";
    let done = false;
    finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(text);
    };
    const timer = setTimeout(() => {
      try {
        rec.stop();
      } catch {
        /* 이미 멈춤 */
      }
      finish();
    }, timeoutMs);
    rec.onresult = (e) => {
      text = Array.from(e.results).map((r) => r[0].transcript).join(" ").trim();
    };
    rec.onerror = (e) => {
      console.warn("[voice] 인식 오류:", e.error);
      finish();
    };
    rec.onend = finish;
  });
  try {
    rec.start();
  } catch (e) {
    console.warn("[voice] 인식 시작 실패:", e);
    finish();
  }
  return {
    promise,
    stop: () => {
      try {
        rec.abort();
      } catch {
        /* 무시 */
      }
      finish();
    },
  };
}

let koVoice = null;
const isKo = (v) => /^ko([-_]|$)/i.test(v?.lang || "");
function findKoVoice() {
  if (koVoice) return koVoice;
  const voices = window.speechSynthesis.getVoices();
  // 안드로이드는 lang 이 "ko-KR"·"ko_KR" 둘 다 있다. 기기 안 목소리(localService)를 먼저
  koVoice = voices.find((v) => isKo(v) && v.localService) || voices.find(isKo) || null;
  return koVoice;
}

/**
 * 한국어 목소리를 찾는다. 목록이 아직 안 왔으면 voiceschanged 를 최대 1.5초 기다린다.
 * 안드로이드 크롬은 목소리를 지정하지 않으면(기본 목소리) 소리가 안 나는 기기가 있다.
 */
export function loadKoVoice(timeoutMs = 1500) {
  if (!canSpeak()) return Promise.resolve(null);
  const hit = findKoVoice();
  if (hit) return Promise.resolve(hit);
  return new Promise((resolve) => {
    const synth = window.speechSynthesis;
    const done = () => {
      clearTimeout(t);
      synth.removeEventListener?.("voiceschanged", done);
      resolve(findKoVoice());
    };
    const t = setTimeout(done, timeoutMs);
    synth.addEventListener?.("voiceschanged", done);
  });
}

/** 말하기. 끝나면(또는 못 하면) resolve */
async function speakBrowser(text) {
  if (!canSpeak() || !text) return;
  const voice = await loadKoVoice();
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ko-KR";
    u.rate = 1.05;
    if (voice) u.voice = voice;
    // 일부 브라우저는 onend 를 빠뜨린다 — 글자 수로 넉넉히 잡은 시간 뒤에는 끝난 것으로 본다
    const guard = setTimeout(resolve, 2500 + text.length * 180);
    window.speechSynthesis.resume(); // 크롬이 멈춤 상태로 둔 경우 풀기
    window.__apbUtterance = u; // 안드로이드 크롬은 말하는 중 객체가 지워지면 소리가 끊긴다 — 붙잡아 둔다
    u.onend = () => {
      clearTimeout(guard);
      resolve();
    };
    u.onerror = () => {
      clearTimeout(guard);
      resolve();
    };
    window.speechSynthesis.speak(u);
  });
}

// ── 서버 음성(사무실 PC 윈도우 한국어 음성 → WAV) ──
// 안드로이드 크롬은 브라우저 음성 합성을 "누른 순간"이 아니면 막는다. <audio> 는 한 번 누른 뒤에는 재생을 허락하므로
// 마이크를 누를 때 같은 <audio> 를 무음으로 한 번 틀어 두고(primeSpeech), 그 뒤의 말은 서버가 만든 WAV 로 튼다.
const SILENT_WAV = "data:audio/wav;base64,UklGRkQDAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YSADAACAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgA==";
let player = null;
let currentStop = null;

/** 서버 음성으로 말하기. 실패하면 false */
function speakServer(text) {
  return new Promise((resolve) => {
    if (!player) return resolve(false);
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      player.onended = player.onerror = null;
      currentStop = null;
      resolve(ok);
    };
    const guard = setTimeout(() => finish(true), 4000 + text.length * 200);
    currentStop = () => finish(true);
    player.onended = () => finish(true);
    player.onerror = () => finish(false);
    player.src = `/api/tts?text=${encodeURIComponent(text)}`;
    player.play().catch((e) => {
      console.warn("[voice] 서버 음성 재생 실패:", e.message);
      finish(false);
    });
  });
}

/** 말하기 — 서버 음성 먼저, 안 되면 브라우저 음성 합성. 끝나면 resolve */
export async function speak(text) {
  if (!text) return;
  if (await speakServer(text)) return;
  await speakBrowser(text);
}

/**
 * 모바일 크롬은 사용자가 누른 그 순간(클릭 처리 안)에 음성 합성을 한 번 시작해야 뒤에 오는 말도 소리를 낸다.
 * 마이크 버튼을 누를 때 소리 없는 짧은 말을 먼저 걸어 둔다.
 */
export function primeSpeech() {
  // 서버 음성용 <audio> — 누른 순간 무음을 한 번 틀어 재생을 허락받는다
  try {
    if (!player) player = new Audio();
    player.src = SILENT_WAV;
    player.play().catch(() => {});
  } catch {
    /* 오디오가 없는 환경 */
  }
  if (!canSpeak()) return;
  const synth = window.speechSynthesis;
  synth.cancel();
  synth.resume();
  const u = new SpeechSynthesisUtterance(" ");
  u.lang = "ko-KR";
  u.volume = 0;
  const v = findKoVoice();
  if (v) u.voice = v;
  window.__apbUtterance = u;
  synth.speak(u);
  synth.getVoices(); // 목소리 목록 로딩도 미리
}

export function stopSpeaking() {
  if (player) {
    player.pause();
    currentStop?.();
  }
  if (canSpeak()) window.speechSynthesis.cancel();
}

// ── 장면 캡처 ──

/**
 * container 안 <video>(또는 목업 <canvas>)에 화면이 나올 때까지 기다린다(최대 timeoutMs). 반환: 요소 또는 null
 * container 는 요소 또는 요소를 돌려주는 함수(아직 화면에 안 붙었을 수 있을 때). failed() 가 true 면 바로 null.
 */
export async function waitForFrame(container, timeoutMs = 7000, failed = () => false) {
  const t0 = Date.now();
  const box = () => (typeof container === "function" ? container() : container);
  while (Date.now() - t0 < timeoutMs) {
    if (failed()) return null;
    const v = box()?.querySelector("video");
    if (v && v.readyState >= 2 && v.videoWidth > 0) {
      // 첫 프레임 직후는 회색일 때가 있어 조금 더 기다린다
      await new Promise((r) => setTimeout(r, 700));
      return v;
    }
    const c = box()?.querySelector("canvas");
    if (c && !v) return c;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

/** 지금 장면 → { b64(JPEG, 머리 없음), url(dataURL, 화면 표시용) } */
export function grabJpeg(media, width = 768) {
  const w0 = media.videoWidth || media.width || 640;
  const h0 = media.videoHeight || media.height || 360;
  const c = document.createElement("canvas");
  c.width = width;
  c.height = Math.round((width * h0) / w0);
  c.getContext("2d").drawImage(media, 0, 0, c.width, c.height);
  const url = c.toDataURL("image/jpeg", 0.8); // 교차 출처로 막히면 여기서 오류
  return { b64: url.slice(url.indexOf(",") + 1), url };
}

/**
 * 서버(AI)에 묻기. 실패하면 null
 * images: 정체 구간 CCTV 장면들 [{ b64, label }] (가까운 순서) — 한 장이면 image 로 보내도 된다
 */
export async function askAi({ image, images, question, data }, timeoutMs = 20000) {
  try {
    const res = await fetch("/api/ai/explain", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image, images, context: { question, data } }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      console.warn("[voice] AI 응답 없음:", res.status, (await res.json().catch(() => ({}))).error);
      return null;
    }
    return await res.json();
  } catch (e) {
    console.warn("[voice] AI 호출 실패:", e.message);
    return null;
  }
}
