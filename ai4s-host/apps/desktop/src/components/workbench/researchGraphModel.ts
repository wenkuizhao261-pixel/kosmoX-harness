import type { ResearchWork } from "@/lib/kosmoxResearch";

export type GraphOpenTarget =
  | { kind: "record"; nodeId: string; title: string }
  | { kind: "file"; path: string; title: string; revision: string }
  | { kind: "trace"; sessionId: string; title: string };

type NodeKind = "question" | "step" | "run" | "artifact" | "decision" | "note";
type Relation = "contains" | "basis" | "produces" | "checks" | "revises";
export interface GraphNode {
  id: string;
  kind: NodeKind;
  label: string;
  title: string;
  detail: string;
  at?: string;
  fields: [string, string][];
  target: GraphOpenTarget;
  trace?: GraphOpenTarget;
  preview?: string;
  revision?: string;
}
export interface GraphEdge {
  from: string;
  to: string;
  relation: Relation;
}
export interface ResearchMap {
  nodes: GraphNode[];
  edges: GraphEdge[];
  groups: Map<string, string[]>;
}

export function labels(zh: boolean) {
  return zh
    ? {
        question: "研究目标",
        step: "研究步骤",
        run: "执行记录",
        artifact: "研究材料",
        revision: "工作修订",
        validation: "结果核验",
        note: "研究笔记",
        input: "固定输入",
        output: "计算结果",
        focus: "当前关注点",
        method: "方法",
        version: "版本",
        outcome: "实际观察",
        objective: "目标",
        reason: "调整理由",
        previous: "此前关注点",
        status: "记录状态",
        limit: "局限",
        error: "错误",
        runId: "引用运行",
        size: "字节数",
        contains: "属于此工作",
        basis: "作为依据",
        produces: "产生",
        checks: "接受核查",
        revises: "修订为",
        passed: "通过",
        failed: "未通过",
        undetermined: "未确定",
        unknown: "未知",
        ref: "引用",
        accepted: "已受理",
        succeeded: "已完成",
      }
    : {
        question: "Research goal",
        step: "Research step",
        run: "Run",
        artifact: "Material",
        revision: "Work revision",
        validation: "Validation",
        note: "Research note",
        input: "Pinned input",
        output: "Run output",
        focus: "Current focus",
        method: "Method",
        version: "Version",
        outcome: "Observation",
        objective: "Objective",
        reason: "Reason for change",
        previous: "Previous focus",
        status: "Recorded status",
        limit: "Limitations",
        error: "Error",
        runId: "Referenced run",
        size: "Bytes",
        contains: "Contains",
        basis: "Provides a basis for",
        produces: "Produces",
        checks: "Checked by",
        revises: "Revised to",
        passed: "Passed",
        failed: "Failed",
        undetermined: "Undetermined",
        unknown: "Unknown",
        ref: "Reference",
        accepted: "Accepted",
        succeeded: "Completed",
      };
}

function fields(values: [string, string | undefined][]): [string, string][] {
  return values.filter((value): value is [string, string] => !!value[1]);
}

export function buildResearchMap(work: ResearchWork, zh: boolean): ResearchMap {
  const l = labels(zh);
  const entries = new Map<string, GraphNode>();
  const edges: GraphEdge[] = [];
  const groups = new Map<string, string[]>();
  function add(
    id: string,
    kind: NodeKind,
    label: string,
    title: string,
    detail: string,
    data: Partial<GraphNode> = {},
  ) {
    if (!entries.has(id))
      entries.set(id, {
        id,
        kind,
        label,
        title,
        detail,
        fields: [],
        target: { kind: "record", nodeId: id, title },
        ...data,
      });
  }
  const root = "work:" + work.id;
  add(root, "question", l.question, work.title, work.focus, {
    fields: fields([[l.focus, work.focus]]),
  });
  for (const run of work.runs ?? []) {
    const rid = "run:" + run.id;
    add(
      rid,
      "run",
      l.run,
      run.method || run.id,
      l[run.status as "succeeded"] || run.status,
      {
        at: run.at,
        fields: fields([
          [l.status, run.status],
          [l.method, run.method],
          [l.version, run.methodRevision],
          [l.error, run.error],
        ]),
        trace: run.sessionId
          ? { kind: "trace", sessionId: run.sessionId, title: run.sessionId }
          : undefined,
      },
    );
    if (run.inputId && run.inputRevision) {
      const id = "input:" + run.inputId + "@" + run.inputRevision;
      add(
        id,
        "artifact",
        l.input,
        run.inputId.slice(0, 12),
        run.inputRevision.slice(0, 12),
        { revision: run.inputRevision },
      );
      edges.push({ from: id, to: rid, relation: "basis" });
    }
    if (run.outputId && run.outputRevision) {
      const id = "output:" + run.outputId + "@" + run.outputRevision;
      add(
        id,
        "artifact",
        l.output,
        "output.json",
        run.outputRevision.slice(0, 12),
        {
          revision: run.outputRevision,
          target: run.outputPath
            ? {
                kind: "file",
                path: run.outputPath,
                title: "output.json",
                revision: run.outputRevision,
              }
            : { kind: "record", nodeId: id, title: l.output },
        },
      );
      edges.push({ from: rid, to: id, relation: "produces" });
    }
  }
  for (const m of work.materials ?? []) {
    const id = "material:" + m.id + "@" + m.revision;
    add(id, "artifact", l.artifact, m.name, m.revision.slice(0, 12), {
      at: m.at,
      revision: m.revision,
      fields: [[l.size, String(m.bytes)]],
      preview:
        m.path && /\.(?:png|jpe?g|webp|gif)$/i.test(m.name)
          ? m.path
          : undefined,
      target: m.path
        ? { kind: "file", path: m.path, title: m.name, revision: m.revision }
        : { kind: "record", nodeId: id, title: m.name },
    });
  }
  for (const event of work.events) {
    const id = event.kind + ":" + event.id;
    const label = l[event.kind];
    const kind =
      event.kind === "revision" || event.kind === "validation"
        ? "decision"
        : event.kind;
    const verdict =
      event.verdict && (l[event.verdict as "undetermined"] || event.verdict);
    add(
      id,
      kind,
      label,
      event.title || event.detail,
      event.outcome || event.reason || verdict || event.detail,
      {
        at: event.at,
        fields: fields([
          [event.kind === "step" ? l.objective : l.outcome, event.detail],
          [l.outcome, event.outcome],
          [l.status, verdict],
          [l.limit, event.limitations],
          [l.reason, event.reason],
          [l.previous, event.previousFocus],
          [l.runId, event.runId],
        ]),
      },
    );
    if (event.runId && entries.has("run:" + event.runId)) {
      edges.push({
        from: "run:" + event.runId,
        to: id,
        relation: event.kind === "validation" ? "checks" : "basis",
      });
    }
  }
  for (const event of work.events.filter((e) => e.kind === "revision")) {
    const earlier = "revision:" + (Number(event.id) - 1);
    if (entries.has(earlier))
      edges.push({
        from: earlier,
        to: "revision:" + event.id,
        relation: "revises",
      });
  }
  // A single-step receipt and its unshared output belong in that step's disclosure.
  // A receipt cited by several records remains visible at the branch or merge point.
  for (const node of entries.values()) {
    if (node.kind !== "run") continue;
    const cites = edges.filter(
      (e) =>
        e.from === node.id &&
        (e.relation === "basis" || e.relation === "checks"),
    );
    if (cites.length !== 1 || entries.get(cites[0].to)?.kind !== "step")
      continue;
    const owner = cites[0].to;
    const related = [
      node.id,
      ...edges
        .filter((e) => e.from === node.id && e.relation === "produces")
        .map((e) => e.to),
    ];
    for (const input of edges.filter(
      (e) => e.to === node.id && e.relation === "basis",
    )) {
      if (edges.filter((e) => e.from === input.from).length === 1)
        related.push(input.from);
    }
    groups.set(owner, [...(groups.get(owner) ?? []), ...related]);
  }
  const nodes = Array.from(entries.values());
  for (const n of nodes) {
    if (n.id !== root && !edges.some((e) => e.to === n.id))
      edges.push({ from: root, to: n.id, relation: "contains" });
  }
  return { nodes, edges, groups };
}

export function visibleMap(
  model: ResearchMap,
  expanded: Set<string>,
  folded: Set<string>,
) {
  const hidden = new Map<string, string>();
  for (const [owner, ids] of model.groups) {
    if (!expanded.has(owner)) ids.forEach((id) => hidden.set(id, owner));
  }
  const nodes = model.nodes.filter((n) => !hidden.has(n.id));
  const seen = new Set<string>();
  const edges = model.edges.flatMap((edge) => {
    const from = hidden.get(edge.from) || edge.from;
    const to = hidden.get(edge.to) || edge.to;
    const key = [from, to, edge.relation].join(" ");
    if (from === to || seen.has(key)) return [];
    seen.add(key);
    return [{ ...edge, from, to }];
  });
  const visible = new Set<string>();
  const root = nodes.find((n) => n.kind === "question");
  function traverse(id: string) {
    if (visible.has(id)) return;
    visible.add(id);
    if (!folded.has(id))
      edges.filter((e) => e.from === id).forEach((e) => traverse(e.to));
  }
  if (root) traverse(root.id);
  return {
    nodes: nodes.filter((n) => visible.has(n.id)),
    edges: edges.filter(
      (e) => visible.has(e.from) && visible.has(e.to) && !folded.has(e.from),
    ),
  };
}

export const CARD_WIDTH = 196;
export const CARD_HEIGHT = 105;
export type Point = { x: number; y: number };

// Longest path columns place a shared child after all contributing branches.
// Vertical order follows stable source order within a column.
export function layoutMap(
  nodes: GraphNode[],
  edges: GraphEdge[],
): Record<string, Point> {
  const indegree = new Map(nodes.map((n) => [n.id, 0]));
  const depths = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  const queue = nodes.filter((n) => !indegree.get(n.id)).map((n) => n.id);
  for (let i = 0; i < queue.length; i++) {
    const id = queue[i];
    for (const edge of edges.filter((e) => e.from === id)) {
      depths.set(
        edge.to,
        Math.max(depths.get(edge.to) ?? 0, (depths.get(id) ?? 0) + 1),
      );
      const next = (indegree.get(edge.to) ?? 1) - 1;
      indegree.set(edge.to, next);
      if (!next) queue.push(edge.to);
    }
  }
  const columns = new Map<number, string[]>();
  for (const n of nodes) {
    const level = depths.get(n.id) ?? 0;
    const bucket = columns.get(level) ?? [];
    bucket.push(n.id);
    columns.set(level, bucket);
  }
  const points: Record<string, Point> = {};
  for (const [level, ids] of columns) {
    ids.forEach((id, i) => {
      points[id] = {
        x: 22 + level * (CARD_WIDTH + 54),
        y: 26 + i * (CARD_HEIGHT + 28),
      };
    });
  }
  return points;
}
