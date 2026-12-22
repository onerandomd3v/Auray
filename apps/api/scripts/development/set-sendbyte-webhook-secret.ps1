$ErrorActionPreference = "Stop"
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..\..\..\..")).Path
$relativeEnvPath = "apps/api/.env.local"
$envPath = Join-Path $repoRoot "apps\api\.env.local"

git -C $repoRoot check-ignore --quiet -- $relativeEnvPath
if ($LASTEXITCODE -ne 0) {
  throw "Refusing to write the webhook secret because apps/api/.env.local is not ignored by Git."
}

$secureSecret = Read-Host "Paste the SendByte endpoint signing secret" -AsSecureString
$secretPointer = [IntPtr]::Zero
$plainSecret = $null
try {
  $secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureSecret)
  $plainSecret = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer)
  if ([string]::IsNullOrWhiteSpace($plainSecret)) {
    throw "The webhook signing secret cannot be empty."
  }

  $content = if (Test-Path -LiteralPath $envPath) {
    [System.IO.File]::ReadAllText($envPath)
  } else {
    ""
  }
  $matches = [regex]::Matches($content, "(?m)^[ \t]*SENDBYTE_WEBHOOK_SECRET[ \t]*=.*$")
  if ($matches.Count -gt 1) {
    throw "Multiple SENDBYTE_WEBHOOK_SECRET entries exist; remove duplicates manually before retrying."
  }

  $entry = "SENDBYTE_WEBHOOK_SECRET=$plainSecret"
  if ($matches.Count -eq 1) {
    $match = $matches[0]
    $content = $content.Substring(0, $match.Index) + $entry + $content.Substring($match.Index + $match.Length)
  } else {
    if ($content.Length -gt 0 -and -not $content.EndsWith("`n") -and -not $content.EndsWith("`r")) {
      $content += [Environment]::NewLine
    }
    $content += $entry + [Environment]::NewLine
  }

  [System.IO.File]::WriteAllText($envPath, $content, [System.Text.UTF8Encoding]::new($false))
  Write-Output "SENDBYTE_WEBHOOK_SECRET saved to apps/api/.env.local; value suppressed."
} finally {
  if ($secretPointer -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
  }
  if ($secureSecret) {
    $secureSecret.Dispose()
  }
  $plainSecret = $null
}
