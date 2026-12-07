// src/components/drive/VoiceAssistant.jsx — 음성 비서 "앞에 왜 막혀?"
// 마이크 버튼 → 질문 듣기 → 경로 앞 정체(돌발) 지점 CCTV 를 골라 띄우고 한 장면 캡처
//  → AI(Claude)가 장면 + 교통 데이터로 "얼마나 앞에서 왜 막히는지" 한두 문장 → 음성으로 읽어 줌.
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
  listenOnce,
  loadKoVoice,
  pickCauseTarget,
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
  const mediaRef = useRef(null);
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
  }, []);
  useEffect(() => () => close(), [close]);

  const run = useCallback(
    async (q) => {
      const id = runRef.current;
      const alive = () => runRef.current === id;
      const s = getState();
      const target = pickCauseTarget(s);
      setQuestion(q || "앞에 왜 막혀?");

      // 1) 바로 대답부터(기다리는 몇 초를 채운다)
      setPhase("looking");
      const said = speak(preface(target));

      // 2) CCTV 띄우기(영상 주소가 없는 전국 목록 CCTV 는 받아 온다)
      let cam = target.cctv;
      if (cam && !cam.url && s.data === "live") cam = await fetchCctv(cam.id, { data: s.data }).catch(() => null);
      if (!alive()) return;
      setCctv(cam || null);

      // 3) 한 장면 캡처
      let image = null;
      if (cam) {
        await new Promise((r) => setTimeout(r, 50)); // 플레이어가 붙을 때까지
        const media = await waitForFrame(mediaRef.current, 7000);
        if (!alive()) return;
        try {
          if (media) image = grabJpeg(media).b64;
        } catch (e) {
          console.warn("[voice] 장면 캡처 실패:", e.message);
        }
      }

      // 4) AI 에 묻기 — 안 되면 데이터 문장
      setPhase("thinking");
      const data = buildContext({ target, jam: s.jam, events: s.events, summary: s.summary, speed: s.speed, destination: s.destination, road: s.road });
      const res = await askAi({ image, question: q, data });
      if (!alive()) return;
      const text = res?.text ? forSpeech(res.text) : fallbackAnswer(s.summary);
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
              <CctvPlayer cctv={cctv} onError={() => setCctv(null)} />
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
              {cctv ? ` · ${cctv.name}` : ""}
            </small>
            <p>{answer || (phase === "listening" ? "듣고 있어요…" : "앞 상황을 확인하고 있어요…")}</p>
          </Caption>
          {!cctv ? (
            <Close type="button" aria-label="닫기" onClick={close}>
              <FiX size={20} />
            </Close>
          ) : null}
        </Panel>
      ) : null}
    </>
  );
}
