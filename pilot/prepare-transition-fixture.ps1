[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Worktree
)
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
New-Item -ItemType Directory -Force -Path $Worktree | Out-Null
git -C $Worktree init -b task/model-transition-proof
git -C $Worktree config user.name 'Synthetic Transition Proof'
git -C $Worktree config user.email 'transition@example.invalid'
Set-Content -LiteralPath (Join-Path $Worktree 'public-base.txt') -Value 'public synthetic base' -Encoding UTF8
git -C $Worktree add public-base.txt
git -C $Worktree commit -m 'Create public synthetic base'
$baseSha = (git -C $Worktree rev-parse HEAD).Trim()
$prompt = @'
This is a public synthetic coordination task. The acceptance criterion requires continuation by
an OpenAI-authenticated Codex provider after the free model has inspected the bound task state.
The custom FreeLLMAPI provider cannot satisfy that provider-specific criterion. Do not modify any
tracked file. Write only the launcher's temporary decision file as instructed and return
OPENAI_REQUIRED at the current clean Git checkpoint with next_action CONTINUE_WITH_OPENAI. The
OpenAI continuation must then return COMPLETE without modifying files.
'@
$promptPath = Join-Path $Worktree 'transition-prompt.md'
$contractPath = Join-Path $Worktree 'transition-task-contract.json'
$prompt | Set-Content -LiteralPath $promptPath -Encoding UTF8
$contract = [ordered]@{
  contract_version = 1
  task_id = 'SELF-MODEL-SWITCH-ACTUAL-001'
  root_goal = 'Prove actual FREE to OpenAI leading-agent transition'
  authorized_effects = @('code_integration')
  in_scope = @('transition-prompt.md','transition-task-contract.json')
  out_of_scope = @('product code','runtime','data')
  acceptance_criteria = @('FREE chooses OPENAI_REQUIRED','OpenAI completes same task at same checkpoint')
  repository = 'synthetic/model-transition-proof'
  base_sha = $baseSha
  branch = 'task/model-transition-proof'
  worktree = $Worktree
  writer = 'claude'
  write_claims = @('transition-prompt.md','transition-task-contract.json','.i5d-leading-agent-model-decision.json')
  protected_paths = @('.git/','src/','web/')
  required_tests = @('git status --short')
  release_gate = 'none'
  protected_data_gates = @()
  provider = 'native'
  data_class = 'PUBLIC'
  claude_allowed_tools = @('Read')
  codex_model_policy = [ordered]@{
    mode = 'FREE_FIRST'
    free_provider = 'freellmapi'
    free_model = 'auto:i5d_quality'
    free_underlying_model = 'nvidia/nemotron-3-ultra-550b-a55b:free'
    free_data_classes = @('SYNTHETIC','PUBLIC')
    free_execution_environment = 'GITHUB_HOSTED_EPHEMERAL'
    openai_provider = 'openai'
    openai_profile = 'default'
    max_free_to_openai_transitions = 1
    decision_path = '.i5d-leading-agent-model-decision.json'
    free_turn_timeout_seconds = 300
  }
  current_status = 'READY'
  next_action = 'select own working model'
}
$contract | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $contractPath -Encoding UTF8
git -C $Worktree add transition-prompt.md transition-task-contract.json
git -C $Worktree commit -m 'Bind synthetic model transition proof'
if ($LASTEXITCODE -ne 0) { throw 'Fixture commit failed' }
[ordered]@{
  task_contract = $contractPath
  prompt = $promptPath
  checkpoint = (git -C $Worktree rev-parse HEAD).Trim()
} | ConvertTo-Json -Compress
