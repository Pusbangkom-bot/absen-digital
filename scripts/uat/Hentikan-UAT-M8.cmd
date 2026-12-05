@echo off
rem Hentikan HANYA instance UAT M8 (PID yang dicatat peluncur). Server operasional :3100 tidak disentuh.
cd /d "%~dp0\..\.."
node scripts\uat\uat-server.mjs stop
pause
