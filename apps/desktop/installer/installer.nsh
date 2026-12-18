; The Windows installer's words (0.9.18), included by electron-builder before
; its own script. Only the first install shows them: an update runs silently
; (src/relaunch.js). The pictures beside them are installerHeader.bmp and
; installerSidebar.bmp in this folder (scripts/installer-art.mjs). The last sentence (1.0.0) points to the
; app's Legal notices, which say what the update checks send.
!ifndef BUILD_UNINSTALLER
  !define MUI_FINISHPAGE_TITLE "Slandr is installed"
  !define MUI_FINISHPAGE_TEXT "It’s in your Start menu and on your desktop.$\r$\n$\r$\nFrom now on Slandr downloads its updates by itself. When one is ready it offers to restart, installs it and opens again where you left it. If you installed it for everyone on this computer, Windows asks you to allow each update first.$\r$\n$\r$\nIt asks slandr.dev for updates every six hours. What that sends, and the licence and source: This computer → Legal notices."
  !define MUI_FINISHPAGE_RUN_TEXT "Open Slandr now"

  ; For the person installing, with no "for everyone" choice (decided 2026-10-20):
  ; an install for everyone asks Windows' permission at every update. electron-builder runs this only on the
  ; install-mode page, which a silent update never shows, and only when Slandr isn't already installed for
  ; everyone here: such an install keeps updating where it is rather than gaining a second copy beside it.
  !macro customInstallMode
    ${if} $hasPerMachineInstallation != "1"
      StrCpy $isForceCurrentInstall "1"
    ${endIf}
  !macroend
!endif
