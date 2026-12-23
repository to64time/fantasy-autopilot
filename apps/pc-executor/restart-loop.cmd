@echo off
rem Update this PC's Yahoo executor to main and restart its loop (audit R-06, Dec 22 2026).
rem
rem The earlier, untracked restart-loop.cmd pulled main into whatever branch was checked out, so on a side branch the
rem pull failed, the loop started again on the old code and nothing said so (the PC ran Dec 6 code for sixteen days).
rem This one stops at the first thing that is not right and says what it is:
rem   1. stops the running loop (the Windows task, then any executor process left behind);
rem   2. refuses to go on when tracked files have local changes (nothing is stashed or thrown away);
rem   3. switches to main and fast-forwards it to origin/main, or stops;
rem   4. installs the packages exactly as the lockfile says;
rem   5. prints the commit it is about to run;
rem   6. starts the loop: through the Windows task "Fantasy Autopilot - Yahoo executor loop" when it exists (the one
rem      launcher: it also starts the loop at logon and again within 5 minutes of an exit), else in this window, where
rem      an exit is followed by a restart after 30 seconds, five times at most.
rem
rem Do not run it within a minute of tapping Approve: a save cut off half way leaves an unverified-write exception.
rem It never signs in to Yahoo, never reads .env and changes nothing but this checkout.
setlocal EnableExtensions EnableDelayedExpansion
cd /d "%~dp0..\.."
if errorlevel 1 goto :fail_cd
set "TASK=Fantasy Autopilot - Yahoo executor loop"
set "LOOP_ARGS=--filter @fa/pc-executor start run --loop 300 --reimport-hours 6"

echo [1/6] Stopping the loop...
schtasks /query /tn "%TASK%" >nul 2>&1
if errorlevel 1 (set "HAS_TASK=0") else (set "HAS_TASK=1")
if "%HAS_TASK%"=="1" schtasks /end /tn "%TASK%" >nul 2>&1
rem Ending the task closes its console only: the node processes are stopped by their own command lines.
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | Where-Object { $_.CommandLine -like '*@fa/pc-executor*' -or ($_.CommandLine -like '*tsx*' -and $_.CommandLine -like '*src/main.ts*' -and $_.CommandLine -like '*--loop*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"

echo [2/6] Checking for local changes...
set "DIRTY="
for /f "delims=" %%L in ('git status --porcelain --untracked-files^=no') do set "DIRTY=1"
if defined DIRTY goto :fail_dirty

echo [3/6] Switching to main and pulling...
git checkout main
if errorlevel 1 goto :fail_checkout
git pull --ff-only origin main
if errorlevel 1 goto :fail_pull

echo [4/6] Installing packages...
call pnpm install --frozen-lockfile
if errorlevel 1 goto :fail_install

echo [5/6] This PC will now run:
git log -1 --format="      %%h  %%cd  %%s" --date=format-local:"%%b %%d %%I:%%M %%p"

echo [6/6] Starting the loop...
if "%HAS_TASK%"=="1" (
  schtasks /run /tn "%TASK%"
  if errorlevel 1 goto :fail_task
  echo Started through the Windows task. Its log: %LOCALAPPDATA%\fantasy-autopilot-loop.log
  echo The site's System page shows the code and the last pass within a few minutes.
  pause
  exit /b 0
)
echo No Windows task named "%TASK%": running the loop in this window. Leave it open.
set /a RESTARTS=0
:loop
call pnpm %LOOP_ARGS%
set /a RESTARTS+=1
if !RESTARTS! GEQ 5 goto :fail_loop
echo The loop exited (restart !RESTARTS! of 5 in 30 seconds; Ctrl+C to stop).
timeout /t 30 /nobreak >nul
goto :loop

:fail_cd
echo STOPPED: could not open the repo folder next to this script.
goto :stopped
:fail_dirty
echo STOPPED: tracked files have local changes, so nothing was pulled and the loop is NOT running.
git status --short --untracked-files=no
echo Commit or undo them (git stash keeps them), then run this again.
goto :stopped
:fail_checkout
echo STOPPED: could not switch to main. The loop is NOT running.
goto :stopped
:fail_pull
echo STOPPED: main could not be fast-forwarded to origin/main (no network, or local commits on main).
echo The loop is NOT running. Nothing was changed.
goto :stopped
:fail_install
echo STOPPED: pnpm install failed. The loop is NOT running.
goto :stopped
:fail_task
echo STOPPED: the Windows task could not be started. Open Task Scheduler and run "%TASK%" by hand.
goto :stopped
:fail_loop
echo STOPPED: the loop exited five times in a row. Read the lines above before starting it again.
goto :stopped
:stopped
pause
exit /b 1
