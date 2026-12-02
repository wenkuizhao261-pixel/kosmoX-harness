import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

const actions = ["context", "handoff", "create_work", "note", "step", "evolution"] as const;
export interface ProjectAction {
  action: (typeof actions)[number];
  work_id?: string;
  title?: string;
  text?: string;
  objective?: string;
  outcome?: string;
}

export const kosmoxProjectTool = {
  name: "kosmox_project",
  description: "Read the project's adopted guidance and Works. Use handoff or evolution to resume a Work. Add a note or a retrospective account. For a new research step call kosmox_research_step before editing.",
  input: {
    type: "object",
    properties: {
      action: { type: "string", enum: actions },
      work_id: { type: "string", description: "Exact Work ID from context; required for handoff, evolution, note and step." },
      title: { type: "string", maxLength: 240 },
      objective: { type: "string", maxLength: 2000 },
      outcome: { type: "string", maxLength: 4000 },
      text: { type: "string", maxLength: 4000 },
    },
    required: ["action"],
    additionalProperties: false,
  },
} as const;

const MAX_REPLY_BYTES = 4 * 1024 * 1024;

function invoke(python: string, directory: string, op: string, args: object, signal?: AbortSignal): Promise<any> {
  return requestCore(python, directory, ["api", directory], {api: 1, id: 1, op, args}, signal)
    .then(reply => {
      if (reply.api !== 1 || !reply.ok) throw new Error(String(reply.error?.message || "Project operation failed."));
      return reply.data;
    });
}

function requestCore(python: string, directory: string, argv: string[], request: object, signal?: AbortSignal, timeoutMs = 20000): Promise<any> {
  if (signal?.aborted) return Promise.reject(new Error("Research request interrupted."));
  return new Promise((resolve, reject) => {
    const child = spawn(python, ["-I", "-B", "-m", "kosmox", ...argv], {
      cwd: directory, windowsHide: true, stdio: ["pipe", "pipe", "pipe"], signal,
    });
    const parts: Buffer[] = [];
    let received = 0;
    const timeout = setTimeout(() => {
      reject(new Error("The project service timed out. Read the Work before retrying."));
      child.kill();
    }, timeoutMs);
    child.stderr.resume();
    child.once("error", () => reject(new Error("The configured KosmoX project service could not start.")));
    child.stdin.on("error", () => reject(new Error("The KosmoX project service connection closed.")));
    child.stdout.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (received <= MAX_REPLY_BYTES) parts.push(chunk);
      else { reject(new Error("Project response exceeded the tool limit.")); child.kill(); }
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) return reject(new Error("The project service exited before completing this request."));
      try {
        const reply = JSON.parse(Buffer.concat(parts).toString("utf8"));
        if (reply.id !== 1) throw new Error("Unexpected project service reply.");
        resolve(reply);
      } catch (error) { reject(error); }
    });
    child.stdin.end(JSON.stringify(request) + "\n");
  });
}

async function readMetadata(dir: string, name: string) {
  const file = join(dir, name);
  const parent = await lstat(dir);
  if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error("Invalid project metadata directory.");
  const meta = await lstat(file);
  if (!meta.isFile() || meta.isSymbolicLink() || meta.size > 64 * 1024) throw new Error("Invalid project metadata.");
  return JSON.parse(await readFile(file, "utf8"));
}

async function bindingFor(root: string) {
  const index = process.env.OPENSCIENCE_KOSMOX_BINDINGS;
  if (index && isAbsolute(index)) {
    const canonical = process.platform === "win32" ? root.replace(/[A-Z]/g, c => c.toLowerCase()) : root;
    const key = createHash("sha256").update(canonical).digest("hex");
    try {
      const row = await readMetadata(index, key + ".json");
      if (row.schema !== "kosmox.ai4s-in-place/1" || row.workspace_key !== key || !row.ai4s_project_id)
        throw new Error("Invalid host-managed workspace binding.");
      if (row.record_store && row.record_store !== "host") throw new Error("Unknown research record store.");
      return { ...row, recordsRoot: row.record_store === "host" ? join(index, "records", key) : root };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  const hostDir = join(root, ".openscience");
  let host;
  try {
    host = await readMetadata(hostDir, "project.json");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // A partial registration must not turn silently into a free conversation.
    const markers = await Promise.all([".kosmox/project.json", ".openscience/kosmox.json"].map(async name => {
      try { await lstat(join(root, name)); return true; }
      catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; }
    }));
    if (markers.some(Boolean)) throw new Error("Incomplete KosmoX project binding.");
    return undefined;
  }
  const bridge = await readMetadata(hostDir, "kosmox.json");
  if (bridge.schema !== "kosmox.ai4s-bridge/1" || !host.id || host.id !== bridge.ai4s_project_id)
    throw new Error("Invalid managed project binding.");
  return { ...bridge, recordsRoot: root };
}

async function boundProject(directory: string) {
  const workspace = await realpath(directory);
  const bridge = await bindingFor(workspace);
  if (!bridge) return undefined;
  const root = bridge.recordsRoot;
  const project = await readMetadata(join(root, ".kosmox"), "project.json");
  if (project.schema !== "kosmox.project/1" || !/^[a-f0-9]{32}$/.test(project.project_id) ||
      !/^[a-f0-9]{32}$/.test(project.copy_id) ||
      project.project_id !== bridge.project_id || project.copy_id !== bridge.copy_id) {
    throw new Error("KosmoX project identity does not match its registered working copy.");
  }
  return { bridge, project, root, workspace };
}

// Validate both guides against the project's pinned bytes before adding either
// to a model request. This path needs no Python installation or model tool call.
export async function residentProjectGuidance(directory: string): Promise<{text: string; skillDigest: string} | undefined> {
  const binding = await boundProject(directory);
  if (!binding) return;
  const { root, project, workspace } = binding;
  const sections = await pinnedSections(root, project);
  const guidance = [
    "KosmoX resident project guidance (Project " + project.project_id + ", copy " + project.copy_id + ")",
    "Follow this project's adopted research guidance using kosmox_project for the current Work. Preserve local researcher instructions and ordinary source material.",
    "Use kosmox_record_change when evidence changes the answer to a research question or bounds that answer. Use kosmox_evolution to resume the reasoning, and handoff to find fixed evidence references. Answer routine lookups directly. Record suggestions as interpretations and relate conflicting results to the earlier change. The researcher can adopt a specific interpretation in the Work.",
    "Read kosmox_work_state before resuming. Use its committed decisions, questions and actions. Keep new proposals distinct from adopted decisions.",
    ...(root !== workspace ? ["This in-place import keeps its research records in the host project store. Use kosmox_project to read and record Work in this working copy."] : []),
    ...sections,
  ].join("\n\n");
  return {text:guidance, skillDigest:project.guides["SKILL.md"]};
}

export const canvasPublicationTool = {
  name:"kosmox_canvas_publish",
  description:"Place a generated workspace image, CSV or source file onto a Work canvas. Create the file first. Reuse the page and object ID for successive stages, starting at sequence 1. The desktop can be closed while publishing.",
  input:{
    type:"object",additionalProperties:false,required:["workId","pageId","objectId","sequence","path"],
    properties:{
      workId:{type:"string",description:"Work identifier returned by kosmox_project."},
      pageId:{type:"string",description:"The target Work page, for example page-1 or a new page ID."},
      objectId:{type:"string",description:"Stable candidate ID; reuse for later stages."},
      sequence:{type:"integer",minimum:1},
      path:{type:"string",description:"Path to the generated file relative to this project."},
      revision:{type:"string",description:"Optional known SHA-256 of the generated file."},
    },
  },
} as const;
export interface CanvasPublication {workId:string;pageId:string;objectId:string;sequence:number;path:string;revision?:string}

export async function publishCanvas(directory:string,input:CanvasPublication,nativeSession:string,signal?:AbortSignal){
  const bound=await boundProject(directory);
  const cli=process.env.KOSMOX_HOST_CLI,state=process.env.KOSMOX_HOST_STATE,python=process.env.KOSMOX_PYTHON;
  if(!bound || !cli || !isAbsolute(cli) || !state || !isAbsolute(state) || !python || !isAbsolute(python)){
    throw Error("A registered project and the installed canvas service are required.");
  }
  const {workId,...stage}=input;
  if(!/^[a-f0-9]{32}$/.test(workId) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(stage.pageId)
    || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(stage.objectId) || !Number.isInteger(stage.sequence) || stage.sequence<1){
    throw Error("Invalid canvas output reference.");
  }
  await invoke(python,bound.root,"session.bind",{work_id:workId,runtime:"opencode",native_id:nativeSession},signal);
  const result=await new Promise<string>((resolve,reject)=>{
    const child=spawn(cli,["canvas-publish","--project",bound.bridge.ai4s_project_id,"--work",workId,"--state-dir",state],{
      cwd:bound.workspace,windowsHide:true,signal,stdio:["pipe","pipe","pipe"],
    });
    let out="",diagnostic="";
    const timeout=setTimeout(()=>{child.kill();reject(Error("Canvas service timed out. Query the Work before retrying."));},30000);
    child.once("error",e=>{clearTimeout(timeout);reject(e);});
    child.stdout.on("data",d=>{out+=d.toString();if(out.length>32768){child.kill();reject(Error("Canvas receipt too large."));}});
    child.stderr.on("data",d=>{diagnostic=(diagnostic+d.toString()).slice(-512);});
    child.stdin.on("error",()=>{});
    child.once("close",code=>{clearTimeout(timeout);if(code!==0)reject(Error(diagnostic.trim()||"Canvas publication failed."));else resolve(out);});
    child.stdin.end(JSON.stringify({...stage,sessionId:nativeSession}));
  });
  return JSON.stringify(JSON.parse(result));
}

async function pinnedSections(root: string, project: any): Promise<string[]> {
  const dir = join(root, ".kosmox", "guides");
  const meta = await lstat(dir);
  if (!meta.isDirectory() || meta.isSymbolicLink()) throw new Error("Invalid project guide directory.");
  return Promise.all(["STANDARD.md", "SKILL.md"].map(async name => {
    const file = join(dir, name);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024) throw new Error("Invalid project guide.");
    const bytes = await readFile(file);
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== project.guides?.[name]) throw new Error("The project's pinned guidance failed verification.");
    return name + " (SHA-256 " + digest + ")\n" + bytes.toString("utf8");
  }));
}

interface ScientificFocus {
  schema: string;
  host_project_id: string;
  project_id: string;
  copy_id: string;
  work_id: string;
  artifact_id: string;
  revision: string;
  representation: string;
  selector_schema: string;
  harmonic: number;
  polarization: "all" | "TE" | "TM";
}
export interface SpectrumAction { action: "inspect" | "run"; focus: ScientificFocus; request_id?: string }
export const kosmoxSpectrumTool = {
  name: "kosmox_spectrum",
  description: "Use a pinned kosmox.spectrum-focus/1 from a researcher's message. Inspect reads one harmonic. Run records a directionality calculation in the specified Work; reuse request_id only to retry the same call.",
  input: {
    type: "object", additionalProperties: false, required: ["action","focus"],
    properties: {
      action: {type:"string",enum:["inspect","run"]},
      request_id: {type:"string",minLength:1,maxLength:128},
      focus: {
        type:"object", additionalProperties:false,
        required:["schema","host_project_id","project_id","copy_id","work_id","artifact_id","revision","representation","selector_schema","harmonic","polarization"],
        properties:{
          schema:{type:"string",const:"kosmox.spectrum-focus/1"}, host_project_id:{type:"string"},
          project_id:{type:"string",pattern:"^[a-f0-9]{32}$"}, copy_id:{type:"string",pattern:"^[a-f0-9]{32}$"},
          work_id:{type:"string",pattern:"^[a-f0-9]{32}$"}, artifact_id:{type:"string",pattern:"^[a-f0-9]{64}$"},
          revision:{type:"string",pattern:"^[a-f0-9]{64}$"}, representation:{type:"string",const:"floquet.periodic-ports@1"},
          selector_schema:{type:"string",const:"floquet.harmonic@1"}, harmonic:{type:"integer"}, polarization:{type:"string",enum:["all","TE","TM"]},
        },
      },
    },
  },
} as const;

export async function spectrumAction(directory: string, input: SpectrumAction, nativeSession: string, signal?: AbortSignal) {
  const python = process.env.KOSMOX_PYTHON;
  if (!python || !isAbsolute(python)) throw new Error("Start the desktop with the research service configured.");
  const bound = await boundProject(directory);
  const f = input.focus;
  if (!bound || !f || f.host_project_id !== bound.bridge.ai4s_project_id ||
      f.project_id !== bound.project.project_id || f.copy_id !== bound.project.copy_id ||
      f.schema !== "kosmox.spectrum-focus/1" || f.representation !== "floquet.periodic-ports@1" ||
      f.selector_schema !== "floquet.harmonic@1" || !/^[a-f0-9]{32}$/.test(f.work_id) ||
      !/^[a-f0-9]{64}$/.test(f.artifact_id) || !/^[a-f0-9]{64}$/.test(f.revision) ||
      !Number.isInteger(f.harmonic) || !["TE","TM","all"].includes(f.polarization))
    throw new Error("Invalid spectrum reference for this session's project.");
  await pinnedSections(bound.root, bound.project);
  // Bind to the real OpenCode session supplied by the tool host, never to a model-provided identity.
  const connection = createHash("sha256").update(JSON.stringify([bound.project.copy_id, f.work_id, nativeSession])).digest("hex").slice(0,32);
  const ref = {artifact_id:f.artifact_id, revision:f.revision};
  if (input.action === "inspect") {
    // Validate the originating Work without recording an inspection as a scientific Run.
    await invoke(python, bound.root, "research.state", {work_id:f.work_id}, signal);
    const result = await invoke(python, bound.root, "input.inspect", ref, signal);
    const rows = result.rows.filter((row: {harmonic: number}) => row.harmonic === f.harmonic);
    if (rows.length !== 1 || result.selector_schema !== f.selector_schema || result.representation !== f.representation)
      throw new Error("Could not resolve this harmonic in the requested representation.");
    return JSON.stringify({focus:f, row:rows[0], unit:result.unit, frequency_unit:result.frequency_unit,
      incident:result.incident, directionality_unit:result.directionality_unit});
  }
  if (input.action !== "run" || !input.request_id?.trim() || input.request_id.length > 128)
    throw new Error("A directionality run requires a request_id.");
  await invoke(python, bound.root, "session.bind", {work_id:f.work_id,runtime:"opencode",native_id:nativeSession,connection_id:connection}, signal);
  const reply = await requestCore(python, bound.root, ["mcp",bound.root,f.work_id,"--connection",connection,"--runtime","opencode"],
    {jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"kosmox_run",arguments:{...ref,
      harmonic:f.harmonic, polarization:f.polarization, request_id:input.request_id}}}, signal);
  if (reply.error || reply.result?.isError || typeof reply.result?.content?.[0]?.text !== "string")
    throw new Error(reply.result?.content?.[0]?.text || "The project service could not resolve the pinned request.");
  return reply.result.content[0].text as string;
}

const agreementFields = {
  objective: {type:"string"}, requirements:{type:"string"}, completion_standard:{type:"string"},
  reference_basis:{type:"string"}, check_method:{type:"string"},
} as const;

const stepTools = {begin:"kosmox_begin_step", read:"kosmox_read_step", list:"kosmox_list_steps",
  revise:"kosmox_revise_step", check:"kosmox_check_step", end:"kosmox_end_step"} as const;
export interface StepAction {
  action: keyof typeof stepTools;
  work_id: string;
  step_id?: string;
  request_id?: string;
  [key: string]: unknown;
}
export const kosmoxResearchStepTool = {
  name: "kosmox_research_step",
  description: "Begin an explicit research step before the first file edit. Wait for the receipt. Capture retries once inside the tool. When continue_research is true, proceed even if the starting workspace is missing. Read/list to resume, revise the agreement with a reason, check against its actual revision, and end with the outcome. Retry a lost reply using the original request_id.",
  input: {type:"object",additionalProperties:false,required:["action","work_id"],properties:{
    action:{type:"string",enum:Object.keys(stepTools)}, work_id:{type:"string",pattern:"^[a-f0-9]{32}$"},
    step_id:{type:"string"}, request_id:{type:"string"}, title:{type:"string"},
    agreement:{type:"object",properties:agreementFields,required:["objective"],additionalProperties:false},
    expected_revision:{type:"integer",minimum:1}, revision:{type:"integer",minimum:1}, checks_before:{type:"integer",minimum:1},
    agreement_revision:{type:"integer",minimum:1}, reason:{type:"string"}, observed:{type:"string"},
    verdict:{type:"string",enum:["passed","failed","undetermined"]}, limitations:{type:"string"},
    run_id:{type:"string"}, status:{type:"string",enum:["completed","failed","interrupted"]},
    outcome:{type:"string"}, limit:{type:"integer",minimum:1},cursor:{type:"string"},
  }},
} as const;

export async function researchStepAction(directory: string, input: StepAction, nativeSession: string, messageId: string, signal?: AbortSignal) {
  const { action, work_id, ...args } = input;
  if (!Object.hasOwn(stepTools, action)) throw new Error("Unknown research step action.");
  return callWorkTool(directory, work_id, stepTools[action], args, nativeSession, messageId, signal);
}

export interface WorkChangeInput { work_id: string; [key: string]: unknown }
const idField = {type: "string", pattern: "^[a-f0-9]{32}$"} as const;
const valueField = {type: "string"} as const;
const locationField = {type: "string", maxLength: 512} as const;
function evidenceSchema(kind: string, fields: Record<string, object>) {
  return {type: "object", additionalProperties: false, required: ["kind", ...Object.keys(fields)],
    properties: {kind: {const: kind}, ...fields, locator: locationField, ...(kind === "step" ? {check_id: idField} : {})}};
}
export const recordChangeTool = {
  name: "kosmox_record_change",
  description: "Record a sourced change to a research question in the selected Work. Use immutable references from the Work, specifying their locations. Record hypotheses as interpretations, and link a challenge to the earlier judgment. For historical reports keep the original date. Reuse request_id on retry.",
  input: {type: "object", additionalProperties: false, required: ["work_id", "request_id", "question", "statement", "kind", "evidence"],
    properties: { work_id: idField, request_id: valueField, question: valueField, statement: valueField,
      kind: {type: "string", enum: ["observation", "interpretation", "challenge"]},
      evidence: {type: "array", minItems: 1, maxItems: 16, items: {oneOf: [
        evidenceSchema("material", {material_id: idField, revision: {type: "string", pattern: "^[a-f0-9]{64}$"}}),
        evidenceSchema("step", {step_id: idField, revision: {type: "integer", minimum: 1}}),
        evidenceSchema("run", {run_id: idField})]}},
      scope: valueField, open_question: valueField, source_at: valueField, source_author: valueField,
      previous_change_id: idField, next_step_id: idField}},
} as const;
export const readEvolutionTool = {
  name: "kosmox_evolution", description: "Read this Work's research changes, or inspect one earlier change by ID.",
  input: {type: "object", additionalProperties: false, required: ["work_id"], properties: {work_id: idField, change_id: idField}},
} as const;

const wholeRevision = {type: "integer", minimum: 0} as const;
const pinnedEvidence = {type:"array", maxItems:16, items:{oneOf:[
  evidenceSchema("material",{material_id:idField,revision:{type:"string",pattern:"^[a-f0-9]{64}$"}}),
  evidenceSchema("step",{step_id:idField,revision:{type:"integer",minimum:1}}),
  evidenceSchema("run",{run_id:idField}),
  evidenceSchema("change",{change_id:idField}),
].map(schema=>({...schema, properties:{...schema.properties,
  role:{enum:["input","reference","deliverable","support","limit","challenge","check"]}}}))}} as const;

export const workStateTools = [
  {name:"kosmox_work_state", description:"Read the committed Work State before continuing work.",
    input:{type:"object", additionalProperties:false, required:["work_id"], properties:{work_id:idField, revision:wholeRevision}}},
  {name:"kosmox_work_history", description:"Read Work State changes in revision order.",
    input:{type:"object", additionalProperties:false, required:["work_id"], properties:{
      work_id:idField, after_revision:wholeRevision, through_revision:wholeRevision, limit:{type:"integer", minimum:1}}}},
  {name:"kosmox_work_commit", description:"Update Work State atomically using its current revision. Proposals remain suggestions until adopted by the researcher.",
    input:{type:"object", additionalProperties:false, required:["work_id","expected_revision","request_id","changes"],
      properties:{work_id:idField, expected_revision:wholeRevision, request_id:valueField, occurred_at:valueField,
        changes:{type:"array", minItems:1, items:{type:"object", additionalProperties:false, required:["kind","id","text","status"],
          properties:{kind:{enum:["decision","question","action","result","focus"]}, id:valueField, text:valueField,
            status:valueField, reason:valueField, scope:valueField, blocked_by:valueField, priority:wholeRevision,
            evidence:pinnedEvidence,
            links:{type:"array",items:{type:"object",additionalProperties:false,required:["kind","id"],properties:{kind:valueField,id:valueField}}}}}}}}}
] as const;

const digestField = {type:"string", pattern:"^[a-f0-9]{64}$"} as const;
export const operationTools = [
  {name:"kosmox_operations", description:"Read the available operations and the release adopted by this Work.",
    input:{type:"object", additionalProperties:false, required:["work_id"], properties:{work_id:idField}}},
  {name:"kosmox_invoke", description:"Run an adopted release with a fixed archive revision and the current Task agreement. Retry the same request_id after interruption.",
    input:{type:"object", additionalProperties:false,
      required:["work_id","operation_id","contract_version","release_id","artifact_id","revision","harmonic","step_id","agreement_revision","request_id"],
      properties:{work_id:idField, operation_id:valueField, contract_version:valueField, release_id:digestField,
        artifact_id:digestField, revision:digestField, harmonic:{type:"integer"}, polarization:{enum:["all","TE","TM"]},
        step_id:idField, agreement_revision:{type:"integer",minimum:1}, request_id:valueField}}},
  {name:"kosmox_invocation", description:"Retrieve an original Work invocation by its request_id or run_id.",
    input:{type:"object", additionalProperties:false, required:["work_id"], properties:{work_id:idField, request_id:valueField, run_id:idField}}}
] as const;

export function workChangeAction(directory: string,
    tool: typeof recordChangeTool.name | typeof readEvolutionTool.name | (typeof workStateTools)[number]["name"] | (typeof operationTools)[number]["name"],
    input: WorkChangeInput, nativeSession: string, messageId: string, signal?: AbortSignal, loadedSkillDigest?: string) {
  const { work_id, ...args } = input;
  return callWorkTool(directory, work_id, tool, args, nativeSession, messageId, signal, loadedSkillDigest);
}

async function callWorkTool(directory: string, work_id: string, tool: string, args: Record<string, unknown>,
    nativeSession: string, messageId: string, signal?: AbortSignal, loadedSkillDigest?: string) {
  const python = process.env.KOSMOX_PYTHON;
  if (!python || !isAbsolute(python)) throw new Error("Start the desktop with its research service configured.");
  const bound = await boundProject(directory);
  if (!bound || !/^[a-f0-9]{32}$/.test(work_id))
    throw new Error("Select a Work in the current research project.");
  await pinnedSections(bound.root, bound.project);
  const connection = createHash("sha256").update(JSON.stringify([bound.project.copy_id, work_id, nativeSession])).digest("hex").slice(0,32);
  await invoke(python, bound.root, "session.bind", {work_id, runtime:"opencode", native_id:nativeSession, connection_id:connection}, signal);
  const observedSkill = tool === "kosmox_invoke" && loadedSkillDigest === bound.project.guides["SKILL.md"]
    ? ["--loaded-skill-sha256", loadedSkillDigest!] : [];
  const reply = await requestCore(python, bound.root,
    ["mcp",bound.root,work_id,"--connection",connection,"--runtime","opencode","--workspace",bound.workspace,"--turn-ref",messageId,...observedSkill],
    {jsonrpc:"2.0",id:1,method:"tools/call",params:{name:tool,arguments:args}}, signal, 120000);
  if (reply.error || reply.result?.isError || typeof reply.result?.content?.[0]?.text !== "string")
    throw new Error(reply.result?.content?.[0]?.text || "The research step could not be saved. Check its status before retrying.");
  return reply.result.content[0].text as string;
}

const ROUTING_ID = {type: "string", pattern: "^[a-f0-9]{32}$"} as const;
const ROUTING_REQUEST = {type: "string", minLength: 1, maxLength: 128} as const;

function routeTool(name: string, description: string, fields: object, required: string[]) {
  return {name, description, input: {
    type: "object", additionalProperties: false,
    properties: {work_id: ROUTING_ID, ...fields}, required: ["work_id", ...required],
  }};
}

const agreementRevision = {type: "integer", minimum: 1};
const memberFields = {step_id: ROUTING_ID, agreement_revision: agreementRevision};
const memberKeys = Object.keys(memberFields);
const planSourceFields = {text: valueField, session_id: ROUTING_ID, message_id: valueField};
const planMember = {
  type: "object", additionalProperties: false, required: memberKeys,
  properties: {...memberFields, depends_on: {type: "array", maxItems: 100, items: {
    type: "object", additionalProperties: false, required: memberKeys,
    properties: {...memberFields, require_assessment: {type:"boolean"}, assessment_revision:agreementRevision, require_check: {type: "boolean"}, check_id: ROUTING_ID,
      require_deliverable: {type: "boolean"}, deliverable: evidenceSchema("material", {material_id: ROUTING_ID, revision: digestField})},
  }}},
};

const fixedAssessment = {type:"object", additionalProperties:false, required:["kind","step_id","agreement_revision","assessment_revision"],
  properties:{kind:{const:"assessment"}, ...memberFields, assessment_revision:agreementRevision}};
const synthesisRefs = {type:"array", maxItems:16, items:{oneOf:[...pinnedEvidence.items.oneOf, fixedAssessment]}};

export const reviewRoutingTools = [
  routeTool("kosmox_coordination_get", "Read the pending decisions and budget of the plan you coordinate.", {plan_id:valueField}, ["plan_id"]),
  routeTool("kosmox_coordination_claim", "Claim the next decision for your authorized plan.", {plan_id:valueField,request_id:ROUTING_REQUEST}, ["plan_id","request_id"]),
  routeTool("kosmox_coordination_decide", "Append related Task agreements, wait for a result, pause to discuss a scope change, or conclude using the fixed assessments.",
    {plan_id:valueField,token:ROUTING_ID,request_id:ROUTING_REQUEST,expected_revision:agreementRevision,reason:valueField,
     action:{enum:["append","wait","discuss","conclude"]},conclusion:valueField,synthesis:synthesisRefs,
     tasks:{type:"array",maxItems:12,items:{type:"object",required:["title","agreement"],additionalProperties:false,properties:{
       title:valueField,agreement:{type:"object",properties:agreementFields,required:["objective"],additionalProperties:false},
       depends_on:planMember.properties.depends_on}}}},
    ["plan_id","token","request_id","expected_revision","reason","action"]),
  routeTool("kosmox_assessment", "Read a specific task assessment with its evidence.", {step_id:ROUTING_ID,assessment_revision:agreementRevision}, ["step_id"]),
  routeTool("kosmox_assess", "Record the evidence and limitations for your executing assignment.",
    {...memberFields,attempt_id:ROUTING_ID,expected_assessment_revision:wholeRevision,body:valueField,scope:valueField,
     limitations:{type:"string"},evidence:pinnedEvidence,request_id:ROUTING_REQUEST,status:{enum:["completed","interrupted","failed"]}},
    ["step_id","agreement_revision","attempt_id","expected_assessment_revision","body","scope","limitations","evidence","request_id"]),
  routeTool("kosmox_plan_list", "Find the coordination plans for this Work.", {}, []),
  routeTool("kosmox_plan_get", "Read the specified plan, fixed Task agreements and unresolved dependencies.",
    {plan_id: valueField, revision: agreementRevision}, ["plan_id"]),
  routeTool("kosmox_plan_revise", "Create or revise a plan for independently verifiable Tasks. Use expected_revision 0 for a new plan. Keep the original question on revision. Cite fixed evidence for a bounded conclusion.",
    {plan_id: valueField, expected_revision: wholeRevision, request_id: ROUTING_REQUEST,
     source: {type: "object", additionalProperties: false, required: ["text"], properties: planSourceFields},
     objective: valueField, completion_standard: valueField, reason: valueField,
     members: {type: "array", minItems: 1, maxItems: 100, items: planMember},
     status: {type: "string", enum: ["active", "paused", "concluded", "cancelled"]},
     conclusion: valueField, synthesis: synthesisRefs,
     native_refs: {type: "array", maxItems: 32, items: {type: "object", additionalProperties: false,
       required: ["kind", "session_id", "text"], properties: {...planSourceFields, kind: {enum: ["goal", "plan"]}}}}},
    ["plan_id", "expected_revision", "request_id", "source", "objective", "completion_standard", "reason", "members"]),
  routeTool("kosmox_route_recall", "Read the bounded handoff sent to this native session, when one exists.",
    {conversation_id: ROUTING_ID}, []),
  routeTool("kosmox_route_source", "Find user messages addressed to the current product conversation and native session.",
    {conversation_id: ROUTING_ID, limit: {type: "integer", minimum: 1, maximum: 20}}, []),
  routeTool("kosmox_route_assign", "Assign a tracked agreement to an authorized executor or independent reviewer.",
    {request_id: ROUTING_REQUEST, conversation_id: ROUTING_ID, message_id: ROUTING_ID,
     step_id: ROUTING_ID, agreement_revision: {type: "integer", minimum: 1},
     plan_id: {type:"string"}, plan_revision: {type:"integer",minimum:1},
     responsibility:{enum:["executor","reviewer"]},capability:valueField,continuation_token:ROUTING_ID,
     target_runtime:valueField,target_adapter_id:valueField,target_account_id:valueField},
    ["request_id", "conversation_id", "message_id", "step_id", "agreement_revision",
     "target_runtime", "target_adapter_id", "target_account_id"]),
  routeTool("kosmox_route_attempt", "Submit a delegated Task with explicitly selected fixed evidence. Query the same attempt if interrupted.",
    {request_id: ROUTING_REQUEST, assignment_id: ROUTING_ID, work_revision: {type: "integer", minimum: 0},
     evidence: {type: "array", maxItems: 16, items: {type: "object"}},
     retry_of_attempt_id: ROUTING_ID, acknowledge_unknown: {type: "boolean"}},
    ["request_id", "assignment_id", "work_revision", "evidence"]),
  routeTool("kosmox_route_query", "Read the original delegated attempt and any returned review.",
    {attempt_id: ROUTING_ID}, ["attempt_id"]),
  routeTool("kosmox_route_cancel", "Request cancellation of this delegated attempt.",
    {attempt_id: ROUTING_ID, request_id: ROUTING_REQUEST}, ["attempt_id", "request_id"]),
];

export async function reviewRoutingAction(directory: string, tool: string,
    input: {work_id: string} & Record<string, unknown>,
    session: string, message: string, signal?: AbortSignal) {
  const {work_id, ...args} = input;
  if (tool === "kosmox_route_assign" || tool === "kosmox_route_attempt") {
    const state = process.env.KOSMOX_HOST_STATE;
    const enabled = state && isAbsolute(state)
      ? await lstat(join(state, "routing-review", "enabled")).catch(() => null)
      : null;
    if (!enabled?.isFile() || enabled.isSymbolicLink()) {
      throw new Error("Enable the Codex reviewer in desktop Settings before delegating.");
    }
  }
  return callWorkTool(directory, work_id, tool, args, session, message, signal);
}

export async function projectAction(directory: string, input: ProjectAction, signal?: AbortSignal): Promise<string> {
  const python = process.env.KOSMOX_PYTHON;
  if (!python || !isAbsolute(python)) throw new Error("Open KosmoX from its desktop launcher to use the project service.");
  const binding = await boundProject(directory);
  if (!binding) throw new Error("Open a registered KosmoX project with valid research records.");
  const { root, project, bridge } = binding;
  // Reject writes as well as reads if the adopted guidance was altered.
  await pinnedSections(root, project);
  const call = (op: string, args = {}) => invoke(python, root, op, args, signal);
  if (input.action === "context") {
    const [state, guide] = await Promise.all([call("workspace.state"), call("project.guide")]);
    return JSON.stringify({ ai4s_project_id: bridge.ai4s_project_id, project_id: project.project_id, copy_id: project.copy_id,
      works: state.works, truncated: state.truncated.works, guide });
  }
  if (input.action === "create_work") return JSON.stringify(await call("work.create", { title: input.title }));
  if (!/^[a-f0-9]{32}$/.test(input.work_id || "")) throw new Error("Select an existing Work from project context.");
  const work = { work_id: input.work_id };
  switch (input.action) {
    case "handoff": return JSON.stringify(await call("work.handoff", work));
    case "evolution": return JSON.stringify(await call("research.evolution", work));
    case "note": return JSON.stringify(await call("note.add", { ...work, text: input.text }));
    case "step": return JSON.stringify(await call("step.record", { ...work, title: input.title, objective: input.objective, outcome: input.outcome }));
    default: throw new Error("Unknown research action.");
  }
}
