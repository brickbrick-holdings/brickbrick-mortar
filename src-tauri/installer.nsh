!macro NSIS_HOOK_POSTINSTALL
  SetShellVarContext current
  CreateDirectory "$DOCUMENTS\Mortar Projects"
!macroend
