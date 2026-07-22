[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$ProjectRoot = Split-Path -Parent $PSScriptRoot
$Failures = [System.Collections.Generic.List[string]]::new()

function Test-Requirement {
    param(
        [bool]$Condition,
        [string]$Message
    )

    if (-not $Condition) {
        $Failures.Add($Message)
    }
}

$RequiredFiles = @(
    'README.md',
    'Jenkinsfile',
    'Jenkinsfile.shared-library.example',
    'app/Dockerfile',
    'app/compose.yaml',
    'app/compose.dev.yaml',
    'jenkins/controller/Dockerfile',
    'jenkins/controller/plugins.txt',
    'jenkins/shared-library/vars/nodeCi.groovy',
    'nexus/compose.yaml',
    'terraform/bootstrap/main.tf',
    'terraform/environments/dev/main.tf',
    'terraform/environments/staging/main.tf',
    'terraform/environments/production/main.tf',
    'ansible/playbooks/configure-jenkins-agent.yml',
    'helm/online-store/Chart.yaml',
    'helm/online-store/templates/deployment.yaml',
    'helm/online-store/templates/service.yaml'
)

foreach ($RelativePath in $RequiredFiles) {
    Test-Requirement (Test-Path -LiteralPath (Join-Path $ProjectRoot $RelativePath)) "Missing required file: $RelativePath"
}

$Readme = Get-Content -LiteralPath (Join-Path $ProjectRoot 'README.md') -Raw
$SectionNumbers = [regex]::Matches($Readme, '(?m)^## ([0-9]+)\.') | ForEach-Object { [int]$_.Groups[1].Value }
Test-Requirement ($SectionNumbers.Count -eq 30) "README must contain exactly 30 numbered level-two sections; found $($SectionNumbers.Count)."
Test-Requirement (($SectionNumbers -join ',') -eq ((1..30) -join ',')) 'README sections must be numbered sequentially from 1 through 30.'

$LabNumbers = [regex]::Matches($Readme, '(?m)^### Lab ([0-9]+):') | ForEach-Object { [int]$_.Groups[1].Value }
Test-Requirement ($LabNumbers.Count -eq 37) "README must contain exactly 37 hands-on labs; found $($LabNumbers.Count)."
Test-Requirement (($LabNumbers -join ',') -eq ((1..37) -join ',')) 'Hands-on labs must be numbered sequentially from 1 through 37.'

$RequiredTopics = @(
    'feature/* -> develop -> staging -> main',
    'multibranch',
    'Nexus',
    'Terraform',
    'Ansible',
    'Docker',
    'Kubernetes',
    'EKS',
    'RDS',
    'rollback',
    'disaster recovery',
    'PowerShell',
    'Groovy',
    'least privilege',
    'Validation pass 1',
    'Validation pass 2'
    'install the required Jenkins plugins click by click',
    'create the Multibranch Pipeline click by click',
    'create and verify the GitHub webhook',
    'add a Nexus username and password',
    'calculate a dynamic immutable application version',
    'create a Jenkins Shared Library repository',
    'bind mount',
    'named volume'
)

foreach ($Topic in $RequiredTopics) {
    Test-Requirement ($Readme -match [regex]::Escape($Topic)) "README is missing required topic: $Topic"
}

$Jenkinsfile = Get-Content -LiteralPath (Join-Path $ProjectRoot 'Jenkinsfile') -Raw
$PipelineRequirements = @(
    "pipeline {",
    "agent { label 'linux-docker' }",
    "stage('Checkout')",
    "npm ci --ignore-scripts",
    'npm run test:unit',
    'npm run test:integration',
    'semgrep scan',
    'gitleaks detect',
    'trivy fs',
    'checkov -d terraform',
    'npm run license:check',
    'syft ',
    'cosign sign',
    'cosign verify',
    'helm rollback',
    'aws ecr describe-images',
    'terraform -chdir=',
    'helm upgrade --install',
    'input {',
    'RELEASE_DIGEST',
    'credentials('
    'safeBranch',
    'BUILD_NUMBER',
    'currentBuild.displayName'
)

foreach ($Requirement in $PipelineRequirements) {
    Test-Requirement ($Jenkinsfile.Contains($Requirement)) "Jenkinsfile is missing: $Requirement"
}

$Terraform = (Get-ChildItem -LiteralPath (Join-Path $ProjectRoot 'terraform') -Recurse -Filter '*.tf' | Get-Content -Raw) -join "`n"
$TerraformRequirements = @(
    'use_lockfile = true',
    'prevent_destroy',
    'manage_master_user_password',
    'resource "aws_vpc"',
    'resource "aws_ecr_repository"',
    'resource "aws_db_instance"',
    'resource "aws_eks_cluster"',
    'resource "aws_eks_access_entry"',
    'endpoint_public_access'
)

foreach ($Requirement in $TerraformRequirements) {
    Test-Requirement ($Terraform.Contains($Requirement)) "Terraform example is missing: $Requirement"
}

$Helm = (Get-ChildItem -LiteralPath (Join-Path $ProjectRoot 'helm') -Recurse -File | Get-Content -Raw) -join "`n"
$HelmRequirements = @(
    'image.digest',
    'startupProbe:',
    'readinessProbe:',
    'livenessProbe:',
    'resources:',
    'runAsNonRoot: true',
    'readOnlyRootFilesystem: true',
    'kind: HorizontalPodAutoscaler',
    'kind: PodDisruptionBudget',
    'kind: NetworkPolicy',
    'kind: ExternalSecret'
)

foreach ($Requirement in $HelmRequirements) {
    Test-Requirement ($Helm.Contains($Requirement)) "Helm chart is missing: $Requirement"
}

$ImplementationFiles = Get-ChildItem -LiteralPath $ProjectRoot -Recurse -File |
    Where-Object { $_.Extension -in @('.tf', '.yaml', '.yml', '.groovy') -or $_.Name -in @('Dockerfile', 'Jenkinsfile') }

foreach ($File in $ImplementationFiles) {
    $Content = Get-Content -LiteralPath $File.FullName -Raw
    Test-Requirement ($Content -notmatch '(?im)(?:image:\s*|FROM\s+)[^\r\n]*:latest\b') "Mutable latest tag found in $($File.FullName)."
    Test-Requirement ($Content -notmatch '\bAKIA[0-9A-Z]{16}\b') "Possible AWS access key found in $($File.FullName)."
}

if ($Failures.Count -gt 0) {
    Write-Host 'Validation failed:' -ForegroundColor Red
    $Failures | ForEach-Object { Write-Host " - $_" -ForegroundColor Red }
    exit 1
}

Write-Host "Validation passed: $($RequiredFiles.Count) required files, 30 ordered sections, 37 ordered hands-on labs, pipeline policy gates, Terraform controls, Helm production controls, and secret/tag checks." -ForegroundColor Green
