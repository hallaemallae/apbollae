@echo off
chcp 65001 >nul
rem 앞볼래 시연 서버 — 학교 내 사무실 PC(ITS·UTIC 허용 IP)를 국내 IP 서버로 쓴다.
rem 창 3개가 뜬다: 프록시(8787) · 웹(3001) · ngrok 터널(고정 https 주소).
rem 주소는 고정이라 카카오 디벨로퍼스·Firebase 승인 도메인에 한 번만 등록하면 된다.
rem ngrok 토큰은 이 PC 의 %%LOCALAPPDATA%%\ngrok\ngrok.yml 에 들어 있다(저장소에 넣지 않음).
cd /d "%~dp0..\web"
start "apbollae-proxy" cmd /k npm run proxy
start "apbollae-web" cmd /k npx vite preview
timeout /t 5 >nul
start "apbollae-tunnel" cmd /k "%USERPROFILE%\tools\ngrok.exe" http 3001 --url=https://payee-passable-partly.ngrok-free.dev
echo 폰에서 https://payee-passable-partly.ngrok-free.dev 를 열어 확인하세요.
