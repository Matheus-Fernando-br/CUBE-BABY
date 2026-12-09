# Cube Baby MB V13 - FASE 1: diagnostico SOMENTE LEITURA (nao envia nada ao dispositivo).
# Uso: powershell -ExecutionPolicy Bypass -File tools\diagnose.ps1
$ErrorActionPreference = 'SilentlyContinue'
$root = Split-Path -Parent $PSScriptRoot
$outDir = Join-Path $root 'backups\diagnostics'
New-Item -ItemType Directory -Force $outDir | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

$pat = 'cube|baby|cuvave|m-?vave|sinco'
$usb = Get-PnpDevice -PresentOnly | Where-Object { $_.InstanceId -like 'USB\*' -or $_.Class -in 'MEDIA','AudioEndpoint','SoftwareDevice' }
$usbInfo = $usb | ForEach-Object {
  [pscustomobject]@{ Name=$_.FriendlyName; Class=$_.Class; Status=$_.Status; InstanceId=$_.InstanceId; Manufacturer=$_.Manufacturer }
}
$midi = Get-CimInstance Win32_SoundDevice | Select-Object Name, Manufacturer, Status, PNPDeviceID
$candidates = $usbInfo | Where-Object { ($_.Name + ' ' + $_.Manufacturer + ' ' + $_.InstanceId) -match $pat }
$audioClassUsb = $usbInfo | Where-Object { $_.Class -in 'MEDIA','AudioEndpoint' -and $_.InstanceId -like 'USB\*' }

$report = [ordered]@{
  generatedAt = (Get-Date).ToString('o')
  os = (Get-CimInstance Win32_OperatingSystem).Caption + ' ' + (Get-CimInstance Win32_OperatingSystem).Version
  mode = 'READ_ONLY'
  expectedSignature = 'SINCO-CubeBaby (MIDI port name, a confirmar)'
  candidates = @($candidates)
  usbAudioDevices = @($audioClassUsb)
  soundDevices = @($midi)
  allUsbPresent = @($usbInfo | Where-Object { $_.InstanceId -like 'USB\VID_*' })
  verdict = $(if ($candidates) { 'POSSIVEL_CUBE_BABY_ENCONTRADA' } else { 'NAO_ENCONTRADA' })
  hints = @(
    'Chave POWER deve estar ligada (a bateria/USB pode carregar com ela desligada, mas nao enumera audio/MIDI).',
    'Use a porta Micro-USB PRINCIPAL (PC/carga), nao a de gravacao movel (PHONE).',
    'O cabo precisa ter vias de dados (cabos so de carga nao enumeram).'
  )
}
$file = Join-Path $outDir "diagnostico-$stamp.json"
$report | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 $file
"Veredito: $($report.verdict)"
"Relatorio: $file"
