# Sets up another shooting computer. Run once in PowerShell, in the Windows
# account that will do the filming:
#   powershell -ExecutionPolicy Bypass -File worker\flow\new-computer.ps1 -Name HZ-FLOW-1
# -CheckOnly only looks; -PrepareOnly installs the programs but takes no orders yet.
# It asks for the order key and the Flow account here; neither is printed or sent anywhere.
param([Parameter(Mandatory)][ValidatePattern('^[A-Z0-9][A-Z0-9-]{2,39}$')][string]$Name, [string]$Runner = "$env:USERPROFILE\lulian-flow-runner", [switch]$CheckOnly, [switch]$PrepareOnly)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
if ($Name -eq 'CREAT16-FLOW-V5') { throw 'This name belongs to the first computer.' }

# 1. Everything that is missing is told at once.
$missing = @()
foreach ($tool in 'node', 'git', 'gh', 'claude', 'python', 'tar') { if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { $missing += "missing program: $tool" } }
if (-not (@("$env:ProgramFiles\Google\Chrome\Application\chrome.exe", "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe", "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe") | Where-Object { Test-Path $_ })) { $missing += 'missing program: Chrome' }
# Windows has a placeholder named python that only opens its shop.
if ((Get-Command python -ErrorAction SilentlyContinue).Source -like '*\WindowsApps\*') { $missing += 'python is only the Microsoft Store placeholder' }
if (Get-Command gh -ErrorAction SilentlyContinue) { $ErrorActionPreference = 'Continue'; gh auth status *> $null; $signedIn = $LASTEXITCODE -eq 0; $ErrorActionPreference = 'Stop'; if (-not $signedIn) { $missing += 'GitHub is not signed in (gh auth login)' } }
foreach ($site in 'https://flow.google.com', 'https://ejspsxjeelhsevldmnhl.supabase.co/rest/v1/') {
  $times = 1..5 | ForEach-Object { [double](curl.exe -s -o NUL -m 15 -w '%{time_total}' $site) ; if ($LASTEXITCODE -ne 0) { -1 } }
  $bad = @($times | Where-Object { $_ -lt 0 }).Count
  Write-Host ("{0}: slowest {1:n1}s, failed {2} of 5" -f ([uri]$site).Host, ($times | Measure-Object -Maximum).Maximum, $bad)
  if ($bad) { $missing += "the line to $(([uri]$site).Host) is not steady" }
}
if ((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory -lt 14GB) { $missing += 'less than 16 GB memory' }
if ($missing) { $missing | ForEach-Object { Write-Host "- $_" -ForegroundColor Yellow }; if ($CheckOnly) { exit 1 }; throw 'Put the points above right first; nothing was installed.' }
if ($CheckOnly) { Write-Host 'This computer is ready.' -ForegroundColor Green; exit 0 }

# 2. Programs, fonts and music from the first computer, then their own parts.
New-Item -ItemType Directory -Force $Runner, "$Runner\jobs", "$Runner\state" | Out-Null
$zip = Join-Path $env:TEMP 'flow-kit-one.zip'
gh release download studio5-orders -p flow-kit-one.zip -O $zip --clobber -R xiandaodashuaige-create/lulian-ai-beauty-ads
if ($LASTEXITCODE -ne 0) { throw 'The kit could not be fetched.' }
tar -xf $zip -C $Runner
if ($LASTEXITCODE -ne 0) { throw 'The kit could not be unpacked.' }
Push-Location $Runner; $env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'; npm ci --no-audit --no-fund; $done = $LASTEXITCODE; Pop-Location; if ($done -ne 0) { throw 'npm could not install the programs.' }
Push-Location $repo; npm ci --no-audit --no-fund; $done = $LASTEXITCODE; Pop-Location; if ($done -ne 0) { throw 'npm could not install the programs.' }
if (-not (Test-Path "$Runner\asr-venv")) { python -m venv "$Runner\asr-venv" }
$py = "$Runner\asr-venv\Scripts\python.exe"
& $py -m pip install -q torch torchaudio --index-url https://download.pytorch.org/whl/cpu
if ($LASTEXITCODE -ne 0) { throw 'The speech engine could not be installed.' }
& $py -m pip install -q funasr==1.4.29 modelscope==1.40.3 pypinyin==0.55.0 jieba==0.42.1 soundfile==0.14.0 onnxruntime==1.32.0 'rembg==2.0.93'
if ($LASTEXITCODE -ne 0) { throw 'The speech checker could not be installed.' }

if ($PrepareOnly) { Write-Host 'Programs installed. Not started: no key asked, no orders taken.' -ForegroundColor Green; exit 0 }

# 3. The order key stays in this Windows account; nothing is shown on screen.
if (-not $env:VIDEO_AGENT_ACCESS) {
  $typed = Read-Host 'Order key (right click to paste, it stays hidden)' -AsSecureString
  $env:VIDEO_AGENT_ACCESS = [Net.NetworkCredential]::new('', $typed).Password
  if ($env:VIDEO_AGENT_ACCESS.Length -lt 32) { throw 'This key is too short.' }
  [Environment]::SetEnvironmentVariable('VIDEO_AGENT_ACCESS', $env:VIDEO_AGENT_ACCESS, 'User')
}
$env:FLOW_ACCOUNTS = Read-Host 'Flow account (mail) for this computer; not one the first computer uses'
$env:FLOW_PROFILES = "$env:LOCALAPPDATA\lulian-flow-$($Name.ToLower())"
$env:FLOW_WORKER_NAME = $Name
$env:FLOW_RUNNER_DIR = $Runner

# 4. The owner signs in to Flow himself, then the worker starts with Windows.
Write-Host 'Chrome opens now. Sign in to Flow, wait for your projects to show, then close that window.'
node "$repo\worker\flow\sign-in.mjs" $env:FLOW_PROFILES
node "$repo\worker\flow\install.mjs" $Runner
