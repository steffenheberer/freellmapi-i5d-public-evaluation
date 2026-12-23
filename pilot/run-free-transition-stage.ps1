[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Worktree,
  [Parameter(Mandatory)][string]$CodexHome,
  [Parameter(Mandatory)][string]$ResultSchema,
  [Parameter(Mandatory)][string]$EvidencePath,
  [Parameter(Mandatory)][string]$HandoffPath
)
$ErrorActionPreference = 'Stop'
$ResultSchema = (Resolve-Path -LiteralPath $ResultSchema).Path
$contractPath = Join-Path $Worktree 'transition-task-contract.json'
$promptPath = Join-Path $Worktree 'transition-prompt.md'
$contract = Get-Content -LiteralPath $contractPath -Raw -Encoding UTF8 | ConvertFrom-Json
$head = (git -C $Worktree rev-parse HEAD).Trim()
$prompt = Get-Content -LiteralPath $promptPath -Raw -Encoding UTF8
$decisionPath = Join-Path $Worktree ([string]$contract.codex_model_policy.decision_path)
if (Test-Path -LiteralPath $decisionPath) { throw 'FREE decision file already exists' }
$fullPrompt = @"
You are the leading Codex agent for TASK_ID $($contract.task_id).
This is a public synthetic model-transition proof.
$prompt
Write only the structured result required by $ResultSchema to exactly:
$($contract.codex_model_policy.decision_path)
Make that write your first and final repository action. Do not modify any other uncommitted path.
The launcher validates and removes the decision file and ends the turn when it is complete.
checkpoint_commit must equal $head.
"@
$lastMessage = Join-Path $env:RUNNER_TEMP 'free-transition-result.json'
$codexSource = (Get-Command codex -ErrorAction Stop).Source
$codex = $codexSource
$prefix = @()
if ([IO.Path]::GetExtension($codexSource) -ieq '.ps1') {
  $codex = (Get-Command pwsh -ErrorAction Stop).Source
  $prefix = @('-NoProfile','-File',$codexSource)
}
$arguments = $prefix + @(
  'exec','--no-subagents','--strict-config','--json','-s','workspace-write',
  '-C',$Worktree,'-o',$lastMessage,
  '-m','auto:i5d_quality','-'
)
$info = [Diagnostics.ProcessStartInfo]::new()
$info.FileName = $codex
$info.WorkingDirectory = $Worktree
$info.UseShellExecute = $false
$info.RedirectStandardInput = $true
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
$info.Environment['CODEX_HOME'] = [IO.Path]::GetFullPath($CodexHome)
foreach ($argument in $arguments) { [void]$info.ArgumentList.Add($argument) }
$process = [Diagnostics.Process]::new()
$process.StartInfo = $info
if (-not $process.Start()) { throw 'Codex did not start' }
$stdoutTask = $process.StandardOutput.ReadToEndAsync()
$stderrTask = $process.StandardError.ReadToEndAsync()
$process.StandardInput.Write($fullPrompt)
$process.StandardInput.Close()
$deadline = [DateTimeOffset]::UtcNow.AddSeconds([int]$contract.codex_model_policy.free_turn_timeout_seconds)
$finished = $false
$decisionReady = $false
while ([DateTimeOffset]::UtcNow -lt $deadline) {
  if ($process.WaitForExit(1000)) { $finished = $true; break }
  if (Test-Path -LiteralPath $decisionPath -PathType Leaf) {
    try {
      $candidate = Get-Content -LiteralPath $decisionPath -Raw -Encoding UTF8
      $decisionReady = [bool]($candidate | Test-Json -SchemaFile $ResultSchema -ErrorAction Stop)
    } catch { $decisionReady = $false }
    if ($decisionReady) { break }
  }
}
if (-not $finished) {
  $process.Kill($true)
  $process.WaitForExit()
}
$events = $stdoutTask.GetAwaiter().GetResult()
$stderrText = $stderrTask.GetAwaiter().GetResult()
if (-not $finished -and -not $decisionReady) { throw 'FREE Codex exceeded the 300 second turn limit' }
if ($process.ExitCode -ne 0 -and -not $decisionReady) {
  $boundedError = ($stderrText -replace '(?i)Bearer\s+\S+', 'Bearer [redacted]').Trim()
  if (-not $boundedError) { $boundedError = ($events -replace '(?i)Bearer\s+\S+', 'Bearer [redacted]').Trim() }
  if ($boundedError.Length -gt 1200) { $boundedError = $boundedError.Substring($boundedError.Length - 1200) }
  throw "FREE Codex failed with exit code $($process.ExitCode): $boundedError"
}
if (-not (Test-Path -LiteralPath $decisionPath -PathType Leaf)) {
  throw 'FREE Codex produced no decision file'
}
$changed = @(git -C $Worktree status --porcelain=v1)
$unexpected = @($changed | Where-Object { $_.Length -lt 4 -or $_.Substring(3).Replace('\','/') -ne '.i5d-leading-agent-model-decision.json' })
if ($unexpected.Count -gt 0) { throw "FREE Codex changed paths outside the decision file: $($unexpected -join ', ')" }
$resultJson = Get-Content -LiteralPath $decisionPath -Raw -Encoding UTF8
try {
  $schemaValid = $resultJson | Test-Json -SchemaFile $ResultSchema -ErrorAction Stop
} catch {
  $preview = $resultJson.Trim()
  if ($preview.Length -gt 1200) { $preview = $preview.Substring(0,1200) }
  throw "FREE result violates the local result schema. Bounded synthetic preview: $preview"
}
if (-not $schemaValid) {
  throw 'FREE result violates the local result schema'
}
$result = $resultJson | ConvertFrom-Json
if ($result.task_id -ne $contract.task_id -or $result.disposition -ne 'OPENAI_REQUIRED') {
  throw 'FREE Codex did not choose the required provider transition'
}
if ($result.checkpoint_commit -ne $head) { throw 'FREE result checkpoint mismatch' }
Remove-Item -LiteralPath $decisionPath -Force
$changed = @(git -C $Worktree status --porcelain=v1)
if ($changed.Count -gt 0) { throw 'FREE transition did not return to a clean worktree' }
$threadId = $null
$inputTokens = 0L
$cachedInputTokens = 0L
$outputTokens = 0L
foreach ($line in ($events -split '\r?\n')) {
  if (-not $line) { continue }
  try { $event = $line | ConvertFrom-Json -ErrorAction Stop } catch { continue }
  if ($event.type -eq 'thread.started') { $threadId = [string]$event.thread_id }
  if ($event.type -eq 'turn.completed' -and $event.usage) {
    $inputTokens += [int64]($event.usage.input_tokens ?? 0)
    $cachedInputTokens += [int64]($event.usage.cached_input_tokens ?? 0)
    $outputTokens += [int64]($event.usage.output_tokens ?? 0)
  }
}
$contractHash = (Get-FileHash -LiteralPath $contractPath -Algorithm SHA256).Hash.ToLowerInvariant()
$handoff = [ordered]@{
  handoff_version = 1
  task_id = [string]$contract.task_id
  contract_sha256 = $contractHash
  repository = [string]$contract.repository
  branch = 'task/model-transition-proof'
  checkpoint_commit = $head
  source_provider = 'freellmapi'
  source_model = 'nvidia/nemotron-3-ultra-550b-a55b:free'
  source_thread_id = $threadId
  decision = 'OPENAI_REQUIRED'
  reason = [string]$result.reason
  next_action = [string]$result.next_action
  created_at = [DateTimeOffset]::UtcNow.ToString('o')
}
$evidence = [ordered]@{
  evidence_version = 1
  task_id = [string]$contract.task_id
  contract_sha256 = $contractHash
  stage = 'Free'
  data_class = 'PUBLIC'
  free_data_allowed = $true
  free_runtime_allowed = $true
  branch = 'task/model-transition-proof'
  final_checkpoint_commit = $head
  transition_count = 0
  final_disposition = 'OPENAI_REQUIRED'
  turns = @([ordered]@{
    provider = 'freellmapi'
    model = 'auto:i5d_quality'
    thread_id = $threadId
    input_tokens = $inputTokens
    cached_input_tokens = $cachedInputTokens
    output_tokens = $outputTokens
    disposition = 'OPENAI_REQUIRED'
    reason = [string]$result.reason
  })
  openai_model_turns = 0
  free_model_turns = 1
  created_at = [DateTimeOffset]::UtcNow.ToString('o')
}
$handoff | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $HandoffPath -Encoding UTF8
$evidence | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $EvidencePath -Encoding UTF8
if (Test-Path -LiteralPath $lastMessage) { Remove-Item -LiteralPath $lastMessage -Force }
$evidence | ConvertTo-Json -Depth 10
