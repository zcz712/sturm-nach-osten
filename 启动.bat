@echo off
cd /d "%~dp0"
title 突击东方 - 一键启动
echo ==============================================
echo   突击东方 电子兵棋 一键启动
echo ==============================================
echo [1/2] 启动联机服务器 ws://localhost:8787 ...
start "SNO-Server-8787" cmd /k "npm run server"
echo [2/2] 启动本地界面 http://localhost:5173 ...
start "SNO-Dev-5173" cmd /k "npm run dev"
timeout /t 4 /nobreak >nul
start "" http://localhost:5173
echo.
echo 已启动：界面 http://localhost:5173 ｜ 联机 ws://localhost:8787
echo 只测热座/人机：可关闭 SNO-Server 窗口（联机用不到它）。
echo 两个窗口都关闭 = 全部停止。本窗口可关。
pause
