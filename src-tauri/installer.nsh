VIAddVersionKey "CompanyName" "BrickBrick LLC"
!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr SHCTX "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr SHCTX "${UNINSTKEY}" "Publisher" "BrickBrick LLC"
  WriteRegStr SHCTX "${UNINSTKEY}" "URLInfoAbout" "https://mortar.brick-brick.org"
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayIcon" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\""
  SetShellVarContext current
  CreateDirectory "$DOCUMENTS\Mortar Projects"
!macroend
