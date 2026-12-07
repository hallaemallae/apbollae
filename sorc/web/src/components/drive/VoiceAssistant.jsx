// src/components/drive/VoiceAssistant.jsx — 음성 비서 "앞에 왜 막혀?"
// 마이크 버튼 → 질문 듣기 → 정체 시작부터 끝난 직후까지 경로 위 CCTV(최대 4대)를 동시에 띄워 한 장면씩 캡처
//  (화면에는 돌발 근처·정체 끝 CCTV 한 대만 크게, 나머지는 안 보이게 재생)
//  → AI(Claude)가 장면들 + 교통 데이터로 "얼마나 앞에서 왜 막히는지" 한두 문장 → 음성으로 읽어 줌.
// 정체가 없으면 예전처럼 앞 CCTV 한 대만 본다.
// 말하는 동안만 지도 위에 CCTV 를 띄우고, 다 말하면 저절로 닫힌다(운전자가 화면을 오래 보지 않게).
// AI 가 안 되면(키 없음·한도·오류) 데이터로 만든 문장으로 답한다.
import React, { useCallback, useEffect, useRef, useState } from "react";
import styled, { keyframes } from "styled-components";
import { FiMic, FiX } from "react-icons/fi";
import CctvPlayer from "./CctvPlayer";
import { fetchCctv } from "../../services/itsApi";
import {
  askAi,
  buildContext,
  canListen,
  fallbackAnswer,
  forSpeech,
  grabJpeg,
  jamFlow,
  listenOnce,
  loadKoVoice,
  mainOf,
  pickCauseTarget,
  pickJamCams,
  preface,
  primeSpeech,
  speak,
  stopSpeaking,
  waitForFrame,
} from "../../utils/voiceAsk";

const pulse = keyframes`
  0% { box-shadow: 0 0 0 0 rgba(215, 16, 28, 0.55); }
  100% { box-shadow: 0 0 0 18px rgba(215, 16, 28, 0); }
`;

const MicBtn = styled.button`
  position: absolute;
  left: 18px; /* 속도 표시(left 12, 폭 72) 가운데 아래 */
  z-index: 7;
  width: 60px;
  height: 60px;
  border-radius: 50%;
  border: none;
  background: ${({ theme, $on }) => ($on ? theme.colors.primary : theme.colors.surface)};
  color: ${({ theme, $on }) => ($on ? "#fff" : theme.colors.primary)};
  box-shadow: ${({ theme }) => theme.shadow.float};
  display: flex;
  align-items: center;
  justify-content: center;
  animation: ${({ $listening }) => ($listening ? pulse : "none")} 1s ease-out infinite;
`;

const Panel = styled.div`
  position: absolute;
  left: 10px;
  right: 10px;
  top: calc(env(safe-area-inset-top) + 10px);
  z-index: 40;
  border-radius: ${({ theme }) => theme.radius.lg}px;
  overflow: hidden;
  background: #0b0e14;
  color: #fff;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
`;

const Media = styled.div`
  position: relative;
  aspect-ratio: 16 / 9;
  background: #0e1012;
`;

const Badge = styled.span`
  position: absolute;
  left: 10px;
  top: 10px;
  z-index: 3;
  padding: 5px 10px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.6);
  font-size: 13px;
  font-weight: 800;
  i {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 6px;
    border-radius: 50%;
    background: ${({ $c }) => $c};
  }
`;

const Close = styled.button`
  position: absolute;
  right: 8px;
  top: 8px;
  z-index: 3;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: none;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
`;

const Caption = styled.div`
  padding: 12px 16px 14px;
  small {
    display: block;
    font-size: 12px;
    color: #9aa3b2;
    margin-bottom: 4px;
  }
  p {
    margin: 0;
    font-size: 19px;
    line-height: 1.4;
    font-weight: 800;
    word-break: keep-all;
  }
`;

// 함께 캡처할 CCTV 들 — 화면 밖(보이지 않게)에서 재생. display:none 이면 영상이 안 풀리는 브라우저가 있어 작게 투명하게 둔다
const Hidden = styled.div`
  position: absolute;
  left: 0;
  top: 0;
  width: 1px;
  height: 1px;
  overflow: hidden;
  opacity: 0;
  pointer-events: none;
  > div {
    width: 320px;
    aspect-ratio: 16 / 9;
  }
`;

const Thumbs = styled.div`
  display: flex;
  gap: 6px;
  margin: 2px 0 8px;
  figure {
    margin: 0;
    flex: 1;
    min-width: 0;
  }
  img {
    width: 100%;
    aspect-ratio: 16 / 9;
    object-fit: cover;
    border-radius: 6px;
    display: block;
  }
  figcaption {
    font-size: 11px;
    color: #9aa3b2;
    text-align: center;
    margin-top: 2px;
    white-space: nowrap;
  }
`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PHASE_LABEL = {
  listening: { text: "듣고 있어요", c: "#D7101C" },
  looking: { text: "CCTV 확인 중", c: "#F2B705" },
  thinking: { text: "AI 분석 중", c: "#F2B705" },
  speaking: { text: "AI 분석", c: "#2E9E5B" },
};

/**
 * @param {object} p
 * @param {() => object} p.getState  누른 순간의 주행 상황 { cctvs, ahead, traffic, jam, events, direction, summary, speed, destination, road, data }
 * @param {number} p.bottom  버튼 위치(px, 아래에서)
 * @param {(open:boolean)=>void} p.onOpenChange  패널이 열리면 true — 본 화면 영상을 잠시 내린다(영상은 한 번에 하나)
 */
export default function VoiceAssistant({ getState, bottom, onOpenChange }) {
  const [phase, setPhase] = useState("idle"); // idle | listening | looking | thinking | speaking
  const [question, setQuestion] = useState("");
  const [cctv, setCctv] = useState(null);
  const [answer, setAnswer] = useState("");
  const [extra, setExtra] = useState([]); // 함께 캡처할(안 보이는) CCTV 들 [{ cctv, km, where }]
  const [thumbs, setThumbs] = useState([]); // 캡처한 장면 [{ url, label }] — 여러 곳을 봤을 때 작게 보여 줌
  const [many, setMany] = useState(0); // 확인하는 정체 구간 CCTV 수
  const mediaRef = useRef(null);
  const extraRefs = useRef(new Map());
  const failedRef = useRef(new Set()); // 영상이 안 나온 CCTV id
  const runRef = useRef(0); // 진행 중인 질문 번호 — 닫으면 바꿔서 늦게 온 결과를 버린다
  const listenRef = useRef(null);

  // 한국어 목소리 목록을 미리 불러 둔다(안드로이드 크롬은 목소리를 지정해야 소리가 나는 기기가 있다)
  useEffect(() => {
    loadKoVoice(3000);
  }, []);

  const open = phase !== "idle";
  useEffect(() => onOpenChange?.(open && !!cctv), [open, cctv, onOpenChange]);

  const close = useCallback(() => {
    runRef.current += 1;
    listenRef.current?.stop();
    stopSpeaking();
    setPhase("idle");
    setCctv(null);
    setAnswer("");
    setQuestion("");
    setExtra([]);
    setThumbs([]);
    setMany(0);
  }, []);
  useEffect(() => () => close(), [close]);

  const run = useCallback(
    async (q) => {
      const id = runRef.current;
      const alive = () => runRef.current === id;
      const s = getState();
      const target = pickCauseTarget(s);
      const cams = pickJamCams(s); // 정체가 없으면 []
      setQuestion(q || "앞에 왜 막혀?");
      failedRef.current = new Set();

      // 1) 바로 대답부터(기다리는 몇 초를 채운다)
      setPhase("looking");
      const said = speak(preface(target, cams, s.jam));

      // 2) CCTV 띄우기(영상 주소가 없는 전국 목록 CCTV 는 받아 온다)
      const resolve = async (c) => (c && !c.url && s.data === "live" ? fetchCctv(c.id, { data: s.data }).catch(() => null) : c);
      let list = (await Promise.all(cams.map(async (x) => ({ ...x, cctv: await resolve(x.cctv) })))).filter((x) => x.cctv);
      let main = mainOf(list, s.events);
      if (!main) {
        const c = await resolve(target.cctv);
        main = c ? { cctv: c, km: target.km, where: null } : null;
        list = main ? [main] : [];
      }
      if (!alive()) return;
      const multi = list.length > 1;
      setMany(multi ? list.length : 0);
      setCctv(main?.cctv || null);
      setExtra(list.filter((x) => x !== main));

      // 3) 장면 캡처 — 모든 CCTV 를 동시에 기다린다(대당 최대 7초)
      await sleep(50); // 플레이어가 붙을 때까지
      const shots = (
        await Promise.all(
          list.map(async (x) => {
            const box = () => (x === main ? mediaRef.current : extraRefs.current.get(x.cctv.id));
            const media = await waitForFrame(box, 7000, () => failedRef.current.has(x.cctv.id));
            try {
              return media ? { ...x, ...grabJpeg(media, multi ? 640 : 768) } : null;
            } catch (e) {
              console.warn("[voice] 장면 캡처 실패:", x.cctv.name, e.message);
              return null;
            }
          })
        )
      ).filter(Boolean);
      if (!alive()) return;
      setExtra([]); // 안 보이는 영상은 바로 끈다
      if (shots.length > 1) setThumbs(shots.map((x) => ({ key: x.cctv.id, url: x.url, label: `${Math.round(x.km * 10) / 10}km · ${x.where}` })));

      // 4) AI 에 묻기 — 안 되면 데이터 문장
      setPhase("thinking");
      const shotCams = shots.filter((x) => x.where); // 정체 구간 CCTV 로 고른 것만 "사진 n" 으로 설명
      const flow = jamFlow(s);
      const data = buildContext({ target, cams: shotCams, jam: s.jam, flow, events: s.events, summary: s.summary, speed: s.speed, destination: s.destination, road: s.road });
      const res = await askAi(
        shotCams.length
          ? {
              images: shotCams.map((x, i) => ({ b64: x.b64, label: `사진 ${i + 1}: ${x.cctv.name}, 지금부터 ${Math.round(x.km * 10) / 10}km, 정체 ${x.where}` })),
              question: q,
              data,
            }
          : { image: shots[0]?.b64 || null, question: q, data }
      );
      if (!alive()) return;
      const text = res?.text ? forSpeech(res.text) : fallbackAnswer(s.summary, flow);
      setAnswer(text);

      // 5) 말하기 — 앞말이 끝난 뒤, 다 말하면 2초 뒤 닫기
      await said;
      if (!alive()) return;
      setPhase("speaking");
      await speak(text);
      if (!alive()) return;
      setTimeout(() => alive() && close(), 2000);
    },
    [getState, close]
  );

  const onMic = () => {
    if (open) return close();
    runRef.current += 1;
    primeSpeech(); // 누른 순간에 음성 출력을 풀어 둔다(모바일 크롬)
    if (!canListen()) {
      // 음성 인식이 없는 브라우저(PC 일부 등) — 누르면 바로 "앞에 왜 막혀?"로 묻는다
      run("");
      return;
    }
    setPhase("listening");
    setQuestion("");
    const l = listenOnce({ timeoutMs: 6000 });
    listenRef.current = l;
    const id = runRef.current;
    l.promise.then((text) => {
      if (runRef.current !== id) return;
      run(text);
    });
  };

  const label = PHASE_LABEL[phase];

  return (
    <>
      <MicBtn type="button" style={{ bottom }} $on={open} $listening={phase === "listening"} aria-label={open ? "음성 비서 닫기" : "음성으로 묻기: 앞에 왜 막혀?"} onClick={onMic}>
        {open ? <FiX size={26} /> : <FiMic size={26} />}
      </MicBtn>

      {open ? (
        <Panel role="dialog" aria-label="음성 비서" aria-live="polite">
          {cctv ? (
            <Media ref={mediaRef}>
              <CctvPlayer
                cctv={cctv}
                onError={() => {
                  failedRef.current.add(cctv.id);
                  setCctv(null);
                }}
              />
              <Badge $c={label.c}>
                <i />
                {label.text}
              </Badge>
              <Close type="button" aria-label="닫기" onClick={close}>
                <FiX size={20} />
              </Close>
            </Media>
          ) : null}
          <Caption>
            <small>
              {question ? `“${question}”` : phase === "listening" ? "“앞에 왜 막혀?”처럼 물어보세요" : ""}
              {many ? ` · 정체 구간 CCTV ${many}곳` : cctv ? ` · ${cctv.name}` : ""}
            </small>
            {thumbs.length ? (
              <Thumbs>
                {thumbs.map((t) => (
                  <figure key={t.key}>
                    <img src={t.url} alt="" />
                    <figcaption>{t.label}</figcaption>
                  </figure>
                ))}
              </Thumbs>
            ) : null}
            <p>{answer || (phase === "listening" ? "듣고 있어요…" : "앞 상황을 확인하고 있어요…")}</p>
          </Caption>
          {!cctv ? (
            <Close type="button" aria-label="닫기" onClick={close}>
              <FiX size={20} />
            </Close>
          ) : null}
          <Hidden aria-hidden="true">
            {extra.map((x) => (
              <div
                key={x.cctv.id}
                ref={(el) => (el ? extraRefs.current.set(x.cctv.id, el) : extraRefs.current.delete(x.cctv.id))}
              >
                <CctvPlayer cctv={x.cctv} onError={() => failedRef.current.add(x.cctv.id)} />
              </div>
            ))}
          </Hidden>
        </Panel>
      ) : null}
    </>
  );
}
