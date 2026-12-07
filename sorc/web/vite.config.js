import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// /api 는 프록시(server/dev-proxy.cjs, 8787)로 넘긴다. 프록시는 ITS·UTIC 허용 IP(학교 내 사무실 PC)에서만 데이터를 받는다.
//   개발: npm run dev     (3001, 고칠 때마다 바로 반영)
//   운영: npm run serve   (빌드본을 3001 로 서빙 — 사무실 PC 를 국내 IP 서버로 쓸 때)
const api = { "/api": { target: "http://127.0.0.1:8787", changeOrigin: true } };

export default defineConfig({
  plugins: [react()],
  server: { port: 3001, host: true, proxy: api },
  // allowedHosts: 터널(ngrok 고정 도메인·Cloudflare 퀵터널)로 들어오는 요청도 받는다.
  preview: { port: 3001, host: true, proxy: api, allowedHosts: [".ngrok-free.app", ".ngrok-free.dev", ".ngrok.app", ".trycloudflare.com"] },
});
