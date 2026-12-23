import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const [dbPath, workspace, firstEvents, resumeEvents, firstExitPath, resumeExitPath, outputPath, sqliteModule] = process.argv.slice(2);
const require = createRequire(import.meta.url);
const Database = require(path.resolve(sqliteModule));
const readJson = (name) => JSON.parse(fs.readFileSync(path.join(workspace, name), "utf8"));
const readEvents = (file) => fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((line) => {
  try { return JSON.parse(line); } catch { return null; }
}).filter(Boolean);
const threadId = (events) => events.find((x) => x.type === "thread.started")?.thread_id ?? null;

const first = readEvents(firstEvents);
const resumed = readEvents(resumeEvents);
const coordination = readJson("coordination-report.json");
const decision = readJson("model-decision.json");
const handoff = readJson("handoff.json");
const db = new Database(dbPath, { readonly: true });
const requests = db.prepare("select platform,model_id,status,input_tokens,output_tokens,latency_ms from requests order by id").all();
db.close();

const firstThreadId = threadId(first);
const resumeThreadId = threadId(resumed);
const curatedModel = "nvidia/nemotron-3-ultra-550b-a55b:free";
const result = {
  generatedAt: new Date().toISOString(),
  isolation: "ephemeral-github-hosted-ubuntu-runner",
  dataClassification: ["PUBLIC", "SYNTHETIC"],
  secretsInjected: false,
  openAICredentialsPresent: false,
  firstExit: Number(fs.readFileSync(firstExitPath, "utf8").trim()),
  resumeExit: Number(fs.readFileSync(resumeExitPath, "utf8").trim()),
  firstThreadId,
  resumeThreadId,
  sameSession: Boolean(firstThreadId && firstThreadId === resumeThreadId),
  agentModelDecision: decision,
  finalCoordination: coordination,
  handoff,
  checkpointMatches: handoff.checkpointSha === process.env.EXPECTED_CHECKPOINT_SHA,
  requests: requests.map((x) => ({ ...x, latency_ms: Number(x.latency_ms) })),
  summary: {
    requestCount: requests.length,
    allRequestsSuccessful: requests.length > 0 && requests.every((x) => x.status === "success"),
    allRequestsUsedCuratedFreeModel: requests.length > 0 && requests.every((x) => x.platform === "kilo" && x.model_id === curatedModel),
    openAIRequestCount: requests.filter((x) => x.platform === "openai").length,
    inputTokens: requests.reduce((sum, x) => sum + Number(x.input_tokens || 0), 0),
    outputTokens: requests.reduce((sum, x) => sum + Number(x.output_tokens || 0), 0),
    autonomousFreeDecision: decision.selectedTier === "FREE" && decision.requiresOpenAI === false && decision.selectedModel === curatedModel,
  },
};

const pass = result.firstExit === 0 && result.resumeExit === 0 && result.sameSession && result.checkpointMatches
  && result.summary.allRequestsSuccessful && result.summary.allRequestsUsedCuratedFreeModel
  && result.summary.openAIRequestCount === 0 && result.summary.autonomousFreeDecision
  && coordination.taskKey === "SELF-MODEL-SWITCH-PILOT-001" && coordination.decision === "CHECKPOINT_HOLD"
  && handoff.sessionContinuity === true && handoff.selectedTier === "FREE";
result.summary.objectivePass = pass;
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`, { mode: 0o600 });
console.log(JSON.stringify(result.summary));
if (!pass) process.exitCode = 1;
