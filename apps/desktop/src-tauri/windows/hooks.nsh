; ContextHUD Windows NSIS uninstaller hook.
; Removes only ContextHUD's own startup values, settings file, and WebView2 cache
; on a full uninstall. Never touches T3 Code, ~/.t3, ~/.claude, ~/.codex, or any
; user files outside ContextHUD's own exact paths.

!macro NSIS_HOOK_POSTUNINSTALL
  ; Guard 1: No-op during in-place upgrades/reinstalls (/UPDATE sets $UpdateMode = 1)
  ; so updating ContextHUD preserves settings and launch-at-startup state.
  ${If} $UpdateMode <> 1
    ; Ensure $APPDATA and $LOCALAPPDATA always resolve to the current user's profile.
    SetShellVarContext current

    ; Guard 2: Remove only ContextHUD's own startup values written by tauri-plugin-autostart
    ; (auto-launch writes both Run and Explorer\StartupApproved\Run). Never delete parent keys.
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "ContextHUD"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "ContextHUD"

    ; Guard 3: Remove only ContextHUD's known settings.json, then remove the folder only if empty
    ; (non-recursive RMDir preserves anything unexpected in $APPDATA\ContextHUD).
    ${If} "$APPDATA" != ""
      ${If} ${FileExists} "$APPDATA\ContextHUD\settings.json"
        Delete "$APPDATA\ContextHUD\settings.json"
      ${EndIf}
      RMDir "$APPDATA\ContextHUD"
    ${EndIf}

    ; Guard 4: Remove only WebView2's EBWebView cache subfolder inside ContextHUD's bundle folder,
    ; then remove the parent bundle folder only if empty (non-recursive RMDir).
    ${If} "$LOCALAPPDATA" != ""
      ${If} ${FileExists} "$LOCALAPPDATA\io.github.contexthud.desktop\EBWebView\*.*"
        RMDir /r "$LOCALAPPDATA\io.github.contexthud.desktop\EBWebView"
      ${EndIf}
      RMDir "$LOCALAPPDATA\io.github.contexthud.desktop"
    ${EndIf}

    ClearErrors
  ${EndIf}
!macroend
