param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^https://')]
    [string]$Url
)

$response = Invoke-WebRequest -Uri $Url -Method Get -TimeoutSec 15
if ($response.StatusCode -ne 200) {
    throw "Smoke test failed with HTTP status $($response.StatusCode)"
}
Write-Host "Smoke test passed: $Url"

