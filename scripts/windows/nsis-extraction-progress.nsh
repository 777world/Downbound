; Downbound local-candidate-only extraction telemetry. Preserve upstream error state.
Var dbDone
Var dbTotal
Var dbLast
Var dbDelta
Var dbHandle
Var dbCallback
Var dbHadError
Function DownboundExtractProgress
  StrCpy $dbHadError 0
  IfErrors 0 +2
  StrCpy $dbHadError 1
  Pop $dbDone
  Pop $dbTotal
  IntCmp $dbDone 0 dbProgressCheck dbProgressEnd dbProgressCheck
  dbProgressCheck:
  IntCmp $dbTotal 0 dbProgressEnd dbProgressEnd dbProgressDelta
  dbProgressDelta:
  IntOp $dbDelta $dbDone - $dbLast
  IntCmp $dbDone $dbTotal dbProgressWrite dbProgressThrottle dbProgressEnd
  dbProgressThrottle:
  IntCmp $dbDelta 4194304 dbProgressWrite dbProgressEnd dbProgressWrite
  dbProgressWrite:
  ClearErrors
  FileOpen $dbHandle "$EXEDIR\downbound-progress-extraction" a
  IfErrors dbProgressEnd
  FileSeek $dbHandle 0 END
  FileWrite $dbHandle "$dbDone $dbTotal$\r$\n"
  FileClose $dbHandle
  StrCpy $dbLast $dbDone
  dbProgressEnd:
  ClearErrors
  StrCmp $dbHadError 1 0 +2
  SetErrors
FunctionEnd
!macro DownboundExtract FILE
  ${If} $EXEFILE == "Downbound Setup.engine.exe"
    StrCpy $dbLast -4194304
    GetFunctionAddress $dbCallback DownboundExtractProgress
    Nsis7z::ExtractWithCallback "${FILE}" $dbCallback
    ${If} ${Errors}
      SetErrors
    ${Else}
      !insertmacro downboundProgress "copy-start"
    ${EndIf}
  ${Else}
    Nsis7z::Extract "${FILE}"
  ${EndIf}
!macroend
