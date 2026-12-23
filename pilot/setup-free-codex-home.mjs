import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const [dbPath, baseUrl, codexHome, sqliteModule] = process.argv.slice(2);
if (![dbPath, baseUrl, codexHome, sqliteModule].every(Boolean)) {
  throw new Error("Expected db, base URL, CODEX_HOME and better-sqlite3 module paths");
}
const require = createRequire(import.meta.url);
const Database = require(path.resolve(sqliteModule));
const model = "nvidia/nemotron-3-ultra-550b-a55b:free";
const profileName = "i5d_quality";
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const deadline = Date.now() + 120_000;
let ready = false;
while (Date.now() < deadline) {
  if (fs.existsSync(dbPath)) {
    try {
      const db = new Database(dbPath, { readonly: true });
      const hasModel = db.prepare("select count(*) n from models where platform='kilo' and model_id=? and enabled=1").get(model).n === 1;
      const hasKey = db.prepare("select count(*) n from api_keys where platform='kilo' and enabled=1").get().n === 1;
      db.close();
      if (hasModel && hasKey) { ready = true; break; }
    } catch {}
  }
  await delay(1000);
}
if (!ready) throw new Error("Curated Kilo model did not become ready");
const db = new Database(dbPath);
const configure = db.transaction(() => {
  let profile = db.prepare("select id from profiles where name=?").get(profileName);
  if (!profile) {
    const created = db.prepare("insert into profiles (name,type,auto_include_new_models,routing_strategy) values (?,'custom',0,'priority')").run(profileName);
    profile = { id: Number(created.lastInsertRowid) };
  }
  db.prepare("update profiles set auto_include_new_models=0, routing_strategy='priority' where id=?").run(profile.id);
  db.prepare("delete from profile_models where profile_id=?").run(profile.id);
  const selected = db.prepare("select id from models where platform='kilo' and model_id=? and enabled=1").get(model);
  db.prepare("insert into profile_models (profile_id,model_db_id,priority,enabled) values (?,?,1,1)").run(profile.id, selected.id);
});
configure();
const apiKey = db.prepare("select value from settings where key='unified_api_key'").get()?.value;
db.close();
if (!apiKey) throw new Error("Unified API key unavailable");
fs.mkdirSync(codexHome, { recursive: true, mode: 0o700 });
fs.writeFileSync(path.join(codexHome, ".env"), "FREELLMAPI_API_KEY=" + apiKey + "\n", { mode: 0o600 });
fs.writeFileSync(path.join(codexHome, "config.toml"), [
  'model = "auto:' + profileName + '"',
  'model_provider = "freellmapi"',
  'model_context_window = 1000000',
  'model_auto_compact_token_limit = 900000',
  'approval_policy = "never"',
  'sandbox_mode = "workspace-write"',
  '',
  '[model_providers.freellmapi]',
  'name = "FreeLLMAPI isolated transition proof"',
  'base_url = "' + baseUrl + '/v1"',
  'wire_api = "responses"',
  'env_key = "FREELLMAPI_API_KEY"',
  'requires_openai_auth = false',
  '',
].join("\n"), { mode: 0o600 });
console.log(JSON.stringify({ configured: true, model, profileName }));
