@echo off
title RAPID RESCUE Server
cd /d "%~dp0"

echo Starting RAPID RESCUE at http://localhost:8000 ...
if not exist "frontend\dist\index.html" (
    echo Building frontend first...
    call npm --prefix frontend run build
)

start "" cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:8000"
python -m uvicorn backend.main:app --host 127.0.0.1 --port 8000
pause
