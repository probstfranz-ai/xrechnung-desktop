; Zusätze zum Installationsprogramm von electron-builder (NSIS).
;
; 1. „Öffnen mit“: Der XRechnung Viewer erscheint bei .xml- und .pdf-Dateien im
;    Menü „Öffnen mit“, ohne das bisherige Standardprogramm zu ändern.
; 2. Kommandozeile: Der Ordner mit xrechnung.exe kommt in den Suchpfad (PATH).
;
; SHCTX ist je nach Installationsart HKCU (nur für mich) oder HKLM (für alle).

!define XRV_PROGID "FPR.XRechnungViewer.Datei"
!define XRV_APPKEY "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
!define XRV_CAPKEY "Software\FPR\XRechnung Viewer\Capabilities"

!macro customInstall
  WriteRegStr SHCTX "${XRV_APPKEY}" "FriendlyAppName" "XRechnung Viewer"
  WriteRegStr SHCTX "${XRV_APPKEY}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "${XRV_APPKEY}\shell\open" "FriendlyAppName" "XRechnung Viewer"
  WriteRegStr SHCTX "${XRV_APPKEY}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHCTX "${XRV_APPKEY}\SupportedTypes" ".xml" ""
  WriteRegStr SHCTX "${XRV_APPKEY}\SupportedTypes" ".pdf" ""

  WriteRegStr SHCTX "Software\Classes\${XRV_PROGID}" "" "E-Rechnung"
  WriteRegStr SHCTX "Software\Classes\${XRV_PROGID}" "FriendlyTypeName" "E-Rechnung"
  WriteRegStr SHCTX "Software\Classes\${XRV_PROGID}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHCTX "Software\Classes\${XRV_PROGID}\shell\open" "FriendlyAppName" "XRechnung Viewer"
  WriteRegStr SHCTX "Software\Classes\${XRV_PROGID}\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
  WriteRegStr SHCTX "Software\Classes\.xml\OpenWithProgids" "${XRV_PROGID}" ""
  WriteRegStr SHCTX "Software\Classes\.pdf\OpenWithProgids" "${XRV_PROGID}" ""
  ; Als Anwendung mit ihren Dateitypen anmelden: So führt Windows das Programm auch unter
  ; Einstellungen > Apps > Standard-Apps und im Dialog „App auswählen“.
  WriteRegStr SHCTX "${XRV_CAPKEY}" "ApplicationName" "XRechnung Viewer"
  WriteRegStr SHCTX "${XRV_CAPKEY}" "ApplicationDescription" "E-Rechnungen ansehen, erstellen, prüfen und in ZUGFeRD umwandeln"
  WriteRegStr SHCTX "${XRV_CAPKEY}\FileAssociations" ".xml" "${XRV_PROGID}"
  WriteRegStr SHCTX "${XRV_CAPKEY}\FileAssociations" ".pdf" "${XRV_PROGID}"
  WriteRegStr SHCTX "Software\RegisteredApplications" "XRechnung Viewer" "${XRV_CAPKEY}"
  ; Explorer über die neuen Einträge informieren (SHCNE_ASSOCCHANGED)
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'

  ${if} $installMode == "all"
    nsExec::Exec '"$INSTDIR\resources\cli\xrechnung.exe" --pfad-eintragen alle'
  ${else}
    nsExec::Exec '"$INSTDIR\resources\cli\xrechnung.exe" --pfad-eintragen'
  ${endif}
  Pop $0
!macroend

!macro customUnInstall
  ${if} $installMode == "all"
    nsExec::Exec '"$INSTDIR\resources\cli\xrechnung.exe" --pfad-entfernen alle'
  ${else}
    nsExec::Exec '"$INSTDIR\resources\cli\xrechnung.exe" --pfad-entfernen'
  ${endif}
  Pop $0

  DeleteRegKey SHCTX "${XRV_APPKEY}"
  DeleteRegKey SHCTX "Software\FPR\XRechnung Viewer"
  DeleteRegKey /ifempty SHCTX "Software\FPR"
  DeleteRegValue SHCTX "Software\RegisteredApplications" "XRechnung Viewer"
  DeleteRegKey SHCTX "Software\Classes\${XRV_PROGID}"
  DeleteRegValue SHCTX "Software\Classes\.xml\OpenWithProgids" "${XRV_PROGID}"
  DeleteRegValue SHCTX "Software\Classes\.pdf\OpenWithProgids" "${XRV_PROGID}"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
