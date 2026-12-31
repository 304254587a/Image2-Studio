$ErrorActionPreference='Stop'
$dir=Join-Path $env:LOCALAPPDATA 'Image2Studio'
[void][IO.Directory]::CreateDirectory($dir)
$zip=Join-Path $dir ('release-'+[guid]::NewGuid().ToString()+'.zip')
$file=Join-Path $dir 'cli-proxy-api-8.1.43.exe'
try {
  Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/router-for-me/CLIProxyAPI/releases/download/v8.1.43/CLIProxyAPI_8.1.43_windows_amd64.zip' -OutFile $zip -TimeoutSec 150
  if((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne 'eb11a4fe5e6a969ba1ba62172f479fbb18eb77ecdbc5d05b9c1508f9abf03484') {throw 'Release digest mismatch'}
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $archive=[IO.Compression.ZipFile]::OpenRead($zip)
  try{[IO.Compression.ZipFileExtensions]::ExtractToFile($archive.GetEntry('cli-proxy-api.exe'),$file,$false)}
  finally{$archive.Dispose()}
} finally {if(Test-Path -LiteralPath $zip){Remove-Item -LiteralPath $zip}}

