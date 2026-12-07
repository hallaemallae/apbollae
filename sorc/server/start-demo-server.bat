@echo off
chcp 65001 >nul
rem 앞볼래 시연 서버 — 학교 내 사무실 PC(ITS·UTIC 허용 IP)를 국내 IP 서버로 쓴다.
rem 창 3개가 뜬다: 프록시(8787) · 웹(3001) · Cloudflare 터널(https 주소).
rem 터널 주소는 켤 때마다 바뀐다 → 새 주소를 카카오 디벨로퍼스(웹 도메인)와 Firebase(승인된 도메인)에 다시 등록해야 한다.
cd /d "%~dp0..\web"
start "apbollae-proxy" cmd /k npm run proxy
start "apbollae-web" cmd /k npx vite preview
timeout /t 5 >nul
start "apbollae-tunnel" cmd /k "%USERPROFILE%\tools\cloudflared.exe" tunnel --no-autoupdate --url http://localhost:3001
echo 터널 창에 나온 https://....trycloudflare.com 주소를 폰으로 열어 확인하세요.
