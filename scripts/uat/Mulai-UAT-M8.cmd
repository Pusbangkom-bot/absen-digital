@echo off
rem Mulai instance UAT M8 (data sintetis) di http://127.0.0.1:3101 - tidak menyentuh server operasional :3100.
cd /d "%~dp0\..\.."
node scripts\uat\uat-server.mjs start
start "" http://127.0.0.1:3101/masuk
pause
