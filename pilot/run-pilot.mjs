import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const [dbPath, baseUrl, outputPath, sqliteModule] = process.argv.slice(2);
if (![dbPath, baseUrl, outputPath, sqliteModule].every(Boolean)) throw new Error("Expected db, base URL, output and better-sqlite3 module paths");
const require = createRequire(import.meta.url);
const Database = require(path.resolve(sqliteModule));

const models = {
  quality: "nvidia/nemotron-3-ultra-550b-a55b:free",
  fast: "nvidia/nemotron-3.5-lightning:free",
};
const profiles = { quality: "i5d_quality", fast: "i5d_fast" };

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForCatalog() {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    if (fs.existsSync(dbPath)) {
      try {
        const db = new Database(dbPath, { readonly: true });
        const count = db.prepare("select count(*) n from models where platform='kilo' and model_id in (?,?)").get(models.quality, models.fast).n;
        const key = db.prepare("select count(*) n from api_keys where platform='kilo' and enabled=1").get().n;
        db.close();
        if (count === 2 && key === 1) return;
      } catch {}
    }
    await delay(1000);
  }
  throw new Error("Timed out waiting for the two curated Kilo models");
}

function configureProfiles() {
  const db = new Database(dbPath);
  const tx = db.transaction(() => {
    for (const [role, profileName] of Object.entries(profiles)) {
      let profile = db.prepare("select id from profiles where name=?").get(profileName);
      if (!profile) {
        const created = db.prepare("insert into profiles (name,type,auto_include_new_models,routing_strategy) values (?,'custom',0,'priority')").run(profileName);
        profile = { id: Number(created.lastInsertRowid) };
      }
      db.prepare("update profiles set auto_include_new_models=0, routing_strategy='priority' where id=?").run(profile.id);
      db.prepare("delete from profile_models where profile_id=?").run(profile.id);
      const model = db.prepare("select id from models where platform='kilo' and model_id=? and enabled=1").get(models[role]);
      if (!model) throw new Error(`Missing curated model ${models[role]}`);
      db.prepare("insert into profile_models (profile_id,model_db_id,priority,enabled) values (?,?,1,1)").run(profile.id, model.id);
    }
  });
  tx();
  const key = db.prepare("select value from settings where key='unified_api_key'").get().value;
  db.close();
  return key;
}

await waitForCatalog();
const apiKey = configureProfiles();
const headers = { authorization: `Bearer ${apiKey}`, "content-type": "application/json" };

async function chat(role, messages, tools) {
  const started = performance.now();
  const response = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify({ model: `auto:${profiles[role]}`, messages, temperature: 0, max_tokens: 800, ...(tools ? { tools, tool_choice: "auto" } : {}) }),
  });
  const body = await response.json();
  return {
    ok: response.ok,
    status: response.status,
    route: response.headers.get("x-routed-via"),
    fallbackTrail: response.headers.get("x-fallback-trail"),
    latencyMs: Math.round(performance.now() - started),
    body,
  };
}

const tasks = [
  {
    id: "public-code-analysis",
    role: "quality",
    selectionReason: "Code race diagnosis needs the stronger reasoning model",
    prompt: "Public synthetic JavaScript review: async function saveAndRead(p,d){ fs.promises.writeFile(p,d); return fs.readFileSync(p,'utf8'); } State the root cause and deterministic fix. Include ROOT_CAUSE and FIX.",
    validate: (text) => text.includes("ROOT_CAUSE") && text.includes("FIX") && /await|promise/i.test(text),
  },
  {
    id: "public-advisory-triage",
    role: "quality",
    selectionReason: "Security fact extraction requires strict version reasoning",
    prompt: "Public advisory facts: installed Vite is 8.2.2; affected range is >=8.2.0 <8.2.5; first fixed version is 8.2.5; the issue affects a network-exposed development server. Return JSON only with affected=true, fixedVersion='8.2.5', and devServerOnly=true.",
    validate: (text) => { try { const x = JSON.parse(text.replace(/^```json\s*|\s*```$/g, "")); return x.affected === true && x.fixedVersion === "8.2.5" && x.devServerOnly === true; } catch { return false; } },
  },
  {
    id: "public-documentation",
    role: "fast",
    selectionReason: "Short constrained documentation favors the faster model",
    prompt: "Write exactly three Markdown bullets from these public synthetic facts: provider Kilo; model free; tools supported. Each bullet must mention exactly one of provider, cost, or tools.",
    validate: (text) => (text.match(/^\s*[-*]\s/gm) ?? []).length === 3 && /Kilo/i.test(text) && /free/i.test(text) && /tool/i.test(text),
  },
  {
    id: "public-classification",
    role: "fast",
    selectionReason: "Small deterministic classification favors the faster model",
    prompt: "Classify these public build artifacts as BUILD or RUNTIME and return a JSON object: package-lock.json=BUILD, dist/index.js=RUNTIME, vite.config.ts=BUILD, freeapi.db=RUNTIME.",
    validate: (text) => { try { const x = JSON.parse(text.replace(/^```json\s*|\s*```$/g, "")); return x["package-lock.json"] === "BUILD" && x["dist/index.js"] === "RUNTIME" && x["vite.config.ts"] === "BUILD" && x["freeapi.db"] === "RUNTIME"; } catch { return false; } },
  },
];

const results = [];
for (let round = 1; round <= 2; round += 1) {
  for (const task of tasks) {
    const run = await chat(task.role, [{ role: "user", content: task.prompt }]);
    const text = run.body?.choices?.[0]?.message?.content ?? "";
    const expectedRoute = `kilo/${models[task.role]}`;
    results.push({
      kind: "representative-task",
      round,
      id: task.id,
      selectedRole: task.role,
      selectedModel: models[task.role],
      selectionReason: task.selectionReason,
      status: run.status,
      route: run.route,
      routeAccepted: run.route === expectedRoute,
      objectivePass: run.ok && run.route === expectedRoute && task.validate(text),
      latencyMs: run.latencyMs,
      usage: run.body?.usage ?? null,
      output: text.slice(0, 1200),
      error: run.body?.error ?? null,
    });
  }
}

const catalogTool = { type: "function", function: { name: "get_public_model_catalog", description: "Return the two approved public free models and their roles", parameters: { type: "object", properties: { taskId: { type: "string" } }, required: ["taskId"], additionalProperties: false } } };
const selectTool = { type: "function", function: { name: "record_model_selection", description: "Record one approved model selection", parameters: { type: "object", properties: { model: { type: "string", enum: [models.quality, models.fast] }, reason: { type: "string" } }, required: ["model", "reason"], additionalProperties: false } } };

const selectionScenarios = [
  { id: "complex-tool-task", requirements: "Complex multi-step tool use; quality is more important than speed", expected: models.quality },
  { id: "short-documentation-task", requirements: "Short deterministic documentation; speed is more important than deep reasoning", expected: models.fast },
];

for (const scenario of selectionScenarios) {
  const user = { role: "user", content: `Select one approved free model for task ${scenario.id}. Requirements: ${scenario.requirements}. First call get_public_model_catalog, then call record_model_selection. Do not name an unlisted model.` };
  const first = await chat("quality", [user], [catalogTool, selectTool]);
  const firstMessage = first.body?.choices?.[0]?.message;
  const catalogCall = firstMessage?.tool_calls?.find((x) => x.function?.name === "get_public_model_catalog");
  let second = null;
  let selectionCall = null;
  let chosen = null;
  let execution = null;
  if (catalogCall) {
    second = await chat("quality", [user, firstMessage, { role: "tool", tool_call_id: catalogCall.id, content: JSON.stringify({ approved: [{ model: models.quality, role: "quality", tools: true }, { model: models.fast, role: "fast", tools: true }] }) }], [catalogTool, selectTool]);
    const secondMessage = second.body?.choices?.[0]?.message;
    selectionCall = secondMessage?.tool_calls?.find((x) => x.function?.name === "record_model_selection");
    try { chosen = JSON.parse(selectionCall?.function?.arguments ?? "{}").model ?? null; } catch {}
    const chosenRole = chosen === models.fast ? "fast" : chosen === models.quality ? "quality" : null;
    if (chosenRole) execution = await chat(chosenRole, [{ role: "user", content: "Complete the selected synthetic task by replying exactly SELECTION_EXECUTED" }]);
  }
  const executionText = execution?.body?.choices?.[0]?.message?.content ?? "";
  results.push({
    kind: "autonomous-selection-and-tool-loop",
    id: scenario.id,
    expectedModel: scenario.expected,
    chosenModel: chosen,
    selectionCorrect: chosen === scenario.expected,
    catalogToolCalled: Boolean(catalogCall),
    selectionToolCalled: Boolean(selectionCall),
    executionStatus: execution?.status ?? null,
    executionRoute: execution?.route ?? null,
    executionPass: Boolean(execution?.ok && executionText.trim() === "SELECTION_EXECUTED"),
    selectorStatuses: [first.status, second?.status ?? null],
    selectorRoutes: [first.route, second?.route ?? null],
    usage: [first.body?.usage ?? null, second?.body?.usage ?? null, execution?.body?.usage ?? null],
    errors: [first.body?.error ?? null, second?.body?.error ?? null, execution?.body?.error ?? null],
  });
}

const representative = results.filter((x) => x.kind === "representative-task");
const selections = results.filter((x) => x.kind === "autonomous-selection-and-tool-loop");
const report = {
  generatedAt: new Date().toISOString(),
  sourceCommit: process.env.FREELLMAPI_COMMIT ?? null,
  isolation: "ephemeral-github-hosted-ubuntu-runner",
  dataClassification: ["PUBLIC", "SYNTHETIC"],
  secretsInjected: false,
  paidFallback: false,
  curatedModels: models,
  summary: {
    representativePasses: representative.filter((x) => x.objectivePass).length,
    representativeTotal: representative.length,
    correctAutonomousSelections: selections.filter((x) => x.selectionCorrect).length,
    autonomousSelectionTotal: selections.length,
    completeToolLoops: selections.filter((x) => x.catalogToolCalled && x.selectionToolCalled && x.executionPass).length,
    toolLoopTotal: selections.length,
    requestsWithErrors: results.flatMap((x) => x.errors ?? (x.error ? [x.error] : [])).filter(Boolean).length,
  },
  results,
};

fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
console.log(JSON.stringify(report.summary));
