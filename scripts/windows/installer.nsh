; Only native-host manifests and extension files are prepared. Browser security
; and consent are not bypassed: no policies, profile edits or silent add-on installs.

!include "FileFunc.nsh"
!include "WinMessages.nsh"
!define DOWNBOUND_SHELL_UNINSTALLER "Downbound Uninstall.exe"
!macro downboundProgress EVENT
  ${If} $EXEFILE == "Downbound Setup.engine.exe"
    Push $R8
    ClearErrors
    FileOpen $R8 "$EXEDIR\downbound-progress-${EVENT}" w
    ${IfNot} ${Errors}
      FileClose $R8
    ${EndIf}
    Pop $R8
    ClearErrors
  ${EndIf}
!macroend
!macro customInstall
  ; Give inventory tools an explicit, authoritative product location.
  ; Do not infer ownership from old product names or shared publisher metadata.
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayName" "Downbound"
  ; The updater downloads verified complete wrapped installers. Its inner
  ; NSIS copy is not a matching differential base and need not be retained.
  ${If} $installMode == "all"
    SetShellVarContext current
  ${EndIf}
  Delete "$LOCALAPPDATA\downbound-updater\installer.exe"
  RMDir "$LOCALAPPDATA\downbound-updater"
  ${If} $installMode == "all"
    SetShellVarContext all
  ${EndIf}
  ; Only the installed NSIS Setup EXE participates in the GitHub updater.
  ; MSI, portable and Store installs intentionally have no marker.
  FileOpen $0 "$INSTDIR\resources\downbound-github-updates" w
  FileWrite $0 "nsis-github"
  FileClose $0

  ; electron-builder has no Start Menu equivalent for its desktop shortcut flag.
  ; The WPF shell passes this when Start Menu creation was unticked.
  ClearErrors
  ${GetParameters} $R0
  ${GetOptions} $R0 "--no-start-menu-shortcut" $R1
  ${IfNot} ${Errors}
    DetailPrint "Start Menu shortcut not requested; removing $newStartMenuLink"
    WinShell::UninstShortcut "$newStartMenuLink"
    Delete "$newStartMenuLink"
    !ifdef MENU_FILENAME
      RMDir "$SMPROGRAMS\${MENU_FILENAME}"
    !endif
  ${EndIf}

  ; The WPF wrapper stages its verified executable prefix beside the inner engine.
  ; The local size candidate does not embed a second copy in the archive.
  ${If} $EXEFILE == "Downbound Setup.engine.exe"
    IfFileExists "$EXEDIR\${DOWNBOUND_SHELL_UNINSTALLER}" downbound_shell_present 0
      SetErrorLevel 2
      Abort "Verified branded uninstaller is missing."
    downbound_shell_present:
    ClearErrors
    CopyFiles /SILENT "$EXEDIR\${DOWNBOUND_SHELL_UNINSTALLER}" "$INSTDIR"
    ${If} ${Errors}
      SetErrorLevel 2
      Abort "Could not install the branded uninstaller."
    ${EndIf}
  ${EndIf}
  ; Keep NSIS as the uninstall engine while presenting the WPF UI through ARP.
  ; The same registry entry is rewritten; no second entry is created.
  ${If} ${FileExists} "$INSTDIR\${DOWNBOUND_SHELL_UNINSTALLER}"
    ${If} $installMode == "CurrentUser"
      StrCpy $R2 "/currentuser"
    ${Else}
      StrCpy $R2 "/allusers"
    ${EndIf}
    WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "UninstallString" '"$INSTDIR\${DOWNBOUND_SHELL_UNINSTALLER}" $R2'
    WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "QuietUninstallString" '"$INSTDIR\${DOWNBOUND_SHELL_UNINSTALLER}" $R2 /S'
    DeleteRegValue SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DownboundShellUninstaller"
    DetailPrint "Registered Downbound Uninstall.exe for Add/Remove Programs"
  ${EndIf}
  DetailPrint "Provisioning Downbound's secure local browser bridge for this user..."
  ; The helper is standalone: it never starts the download database/server and
  ; provisions every supported browser, including browsers installed later.
  !insertmacro downboundProgress "browser-start"
  ClearErrors
  ExecWait '"$INSTDIR\Downbound.exe" --setup-browser-hosts --quiet' $0
  ${If} ${Errors}
  ${OrIf} $0 != 0
    DetailPrint "Browser bridge provisioning failed; Downbound will retry on first launch and show diagnostics in Browser integration."
  ${Else}
    !insertmacro downboundProgress "browser-ok"
  ${EndIf}
!macroend
!macro customUnInstall
  ${IfNot} ${isUpdated}
    ${If} $installMode == "all"
      SetShellVarContext current
    ${EndIf}
    Delete "$LOCALAPPDATA\downbound-updater\installer.exe"
    RMDir "$LOCALAPPDATA\downbound-updater"
    ${If} $installMode == "all"
      SetShellVarContext all
    ${EndIf}
    ; The interactive WPF uninstaller already handled this as a visible stage.
    ClearErrors
    ${GetParameters} $R0
    ${GetOptions} $R0 "--hosts-unregistered" $R1
    ${If} ${Errors}
      DetailPrint "Removing Downbound native messaging registrations for this user..."
      ExecWait '"$INSTDIR\Downbound.exe" --unregister-browser-hosts --quiet' $0
      ${If} $0 != 0
        DetailPrint "Some browser bridge files were locked. Close browsers to remove remaining files."
      ${EndIf}
    ${Else}
      DetailPrint "Native messaging registrations were already removed by Downbound Uninstall."
    ${EndIf}
  ${EndIf}
!macroend
