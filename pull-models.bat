@echo off
cd /d "%~dp0"
python 拉取模型.py %*
set RC=%ERRORLEVEL%
if "%~1"=="" pause
exit /b %RC%
