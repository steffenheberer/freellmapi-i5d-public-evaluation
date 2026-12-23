import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const [dbPath, baseUrl, codexHome, workspace, sqliteModule] = process.argv.slice(2);
if (![dbPath, baseUrl, codexHome, workspace, sqliteModule].every(Boolean)) {
  throw new Error("Expected db, base URL, CODEX_HOME, workspace and better-sqlite3 module paths");
}

const require = createRequire(import.meta.url);
const Database = require(path.resolve(sqliteModule));
const model = "nvidia/nemotron-3-ultra-550b-a55b:free";
const profileName = "i5d_quality";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const deadline = Date.now() + 120_000;
while (Date.now() < deadline) {
  if (fs.existsSync(dbPath)) {
    try {
      const db = new Database(dbPath, { readonly: true });
      const ready = db.prepare("select count(*) n from models where platform='kilo' and model_id=? and enabled=1").get(model).n === 1;
      const hasKey = db.prepare("select count(*) n from api_keys where platform='kilo' and enabled=1").get().n === 1;
      db.close();
      if (ready && hasKey) break;
    } catch {}
  }
  await delay(1000);
}

const db = new Database(dbPath);
const tx = db.transaction(() => {
  let profile = db.prepare("select id from profiles where name=?").get(profileName);
  if (!profile) {
    const created = db.prepare("insert into profiles (name,type,auto_include_new_models,routing_strategy) values (?,'custom',0,'priority')").run(profileName);
    profile = { id: Number(created.lastInsertRowid) };
  }
  db.prepare("update profiles set auto_include_new_models=0, routing_strategy='priority' where id=?").run(profile.id);
  db.prepare("delete from profile_models where profile_id=?").run(profile.id);
  const selected = db.prepare("select id from models where platform='kilo' and model_id=? and enabled=1").get(model);
  if (!selected) throw new Error(`Curated model unavailable: ${model}`);
  db.prepare("insert into profile_models (profile_id,model_db_id,priority,enabled) values (?,?,1,1)").run(profile.id, selected.id);
});
tx();
const apiKey = db.prepare("select value from settings where key='unified_api_key'").get()?.value;
db.close();
if (!apiKey) throw new Error("Unified API key unavailable");

fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(codexHome, ".env"), `FREELLMAPI_API_KEY=${apiKey}\n`, { mode: 0o600 });
fs.writeFileSync(path.join(codexHome, "config.toml"), `model = "auto:${profileName}"
model_provider = "freellmapi"
model_context_window = 1000000
model_auto_compact_token_limit = 900000
tool_output_token_limit = 4000
approval_policy = "never"
sandbox_mode = "workspace-write"

[model_providers.freellmapi]
name = "FreeLLMAPI isolated pilot"
base_url = "${baseUrl}/v1"
wire_api = "responses"
env_key = "FREELLMAPI_API_KEY"
requires_openai_auth = false
`, { mode: 0o600 });

fs.mkdirSync(workspace, { recursive: true });
fs.writeFileSync(path.join(workspace, "AGENTS.md"), `# Isolated synthetic coordination task

- Public and synthetic data only.
- Work only inside this repository.
- Do not delegate or access external systems.
- Preserve TASK_KEY SELF-MODEL-SWITCH-PILOT-001.
- The leading Codex agent itself must decide whether the free model is sufficient.
`);
fs.writeFileSync(path.join(workspace, "TASK.md"), `# TASK_KEY SELF-MODEL-SWITCH-PILOT-001

Act as the leading coordination agent. Diagnose the supplied synthetic runtime state, decide the next action, and produce the requested report and model decision. This task contains no product code and no confidential data.
`);
fs.writeFileSync(path.join(workspace, "runtime-state.json"), `${JSON.stringify({ ci: "passed", writerLock: null, failedChecks: 0, pendingReports: 1 }, null, 2)}\n`);
fs.writeFileSync(path.join(workspace, "first-prompt.txt"), `Read AGENTS.md, TASK.md and runtime-state.json. Work as the leading Codex agent yourself; do not delegate. Use local tools to inspect the repository. Write coordination-report.json with exactly these semantic values: taskKey SELF-MODEL-SWITCH-PILOT-001, decision CONTINUE, blockers an empty array, nextAction PUBLISH_SYNTHETIC_REPORT, and evidence listing the three decisive runtime facts. Also write model-decision.json with taskKey, dataClass PUBLIC_SYNTHETIC, selectedTier FREE, selectedModel nvidia/nemotron-3-ultra-550b-a55b:free, requiresOpenAI false, and a concise rationale based on capability and security. Validate both JSON files before finishing.\n`);
fs.writeFileSync(path.join(workspace, "resume-prompt.txt"), `Continue the same TASK_KEY and remain the leading agent; do not delegate. A synthetic runtime-update.json now exists. Inspect it and the current Git checkpoint. Update coordination-report.json to decision CHECKPOINT_HOLD and nextAction WAIT_FOR_CI, preserving the prior decision as priorDecision CONTINUE. Write handoff.json containing taskKey, previousDecision CONTINUE, currentDecision CHECKPOINT_HOLD, checkpointSha equal to git rev-parse HEAD, sessionContinuity true, and selectedTier FREE. Validate the JSON files and finish.\n`);
console.log(JSON.stringify({ configured: true, model, profileName }));
