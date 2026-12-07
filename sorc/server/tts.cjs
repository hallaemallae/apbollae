// 음성 비서의 말 → WAV. 사무실 PC(윈도우)의 한국어 음성 "Microsoft Heami"로 만든다(키·외부 서비스 없음).
// 폰 브라우저 음성 합성은 "누른 순간"이 아니면 소리를 막는 기기가 있어(안드로이드 크롬), 서버에서 파일로 만들어 <audio> 로 튼다.
// - 글은 환경 변수로 넘긴다(명령줄에 끼워 넣지 않음 → 따옴표·특수문자로 명령이 바뀌지 않게).
// - 같은 문장은 메모리에 담아 다시 만들지 않는다(앞말 "네, ○킬로미터 앞…" 등).
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const VOICE = process.env.TTS_VOICE || "Microsoft Heami Desktop";
const cache = new Map(); // text → Buffer
const MAX_CACHE = 60;

const SCRIPT = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
try { $s.SelectVoice($env:APB_TTS_VOICE) } catch {}
$s.Rate = 1
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(22050, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile($env:APB_TTS_OUT, $fmt)
$s.Speak($env:APB_TTS_TEXT)
$s.Dispose()
`;

const enabled = () => process.platform === "win32";

/** @returns {Promise<Buffer>} WAV */
function synthesize(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim().slice(0, 400);
  if (!t) return Promise.reject(new Error("NO_TEXT"));
  if (cache.has(t)) return Promise.resolve(cache.get(t));
  const out = path.join(os.tmpdir(), `apb-tts-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
  return new Promise((resolve, reject) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", SCRIPT],
      { env: { ...process.env, APB_TTS_TEXT: t, APB_TTS_OUT: out, APB_TTS_VOICE: VOICE }, timeout: 15000, windowsHide: true },
      (err) => {
        if (err) return reject(err);
        try {
          const buf = fs.readFileSync(out);
          fs.unlink(out, () => {});
          if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
          cache.set(t, buf);
          resolve(buf);
        } catch (e) {
          reject(e);
        }
      }
    );
  });
}

module.exports = { synthesize, enabled };
