/** @typedef {{id: string, parents: string[]}} GraphCommit */
/** @typedef {{row: number, startLane: number, endLane: number, merge: boolean, color: string}} PendingEdge */
/** @typedef {PendingEdge & {end: number, continuation?: boolean}} GraphEdge */

export const ROW_HEIGHT = 28;
const LANE_COLORS = ["main", "fix", "refresh", "perf", "docs"];

/** @param {string | null | undefined} id */
export const shortId = (id) => id ? id.slice(0, 8) : "";
/** @param {number} lane */
export const xFor = (lane, step = 17) => 15 + lane * step;

/**
 * @param {GraphCommit[]} commits
 * @param {string | null | undefined} pinned
 * @param {Set<string> | null} [history]
 */
export function layoutGraph(commits, pinned, history = null) {
  const available = new Map(commits.map((commit, index) => [commit.id, index]));
  /** @type {Set<string>} */
  const spine = history ?? new Set();
  if (!history) {
    for (let id = pinned; id != null && !spine.has(id);) {
      const row = available.get(id);
      if (row === undefined) break;
      spine.add(id);
      id = commits[row].parents[0];
    }
  }
  /** @param {string} id */
  const onSpine = (id) => id === pinned || spine.has(id);

  /** @type {(string | null)[]} */
  const active = [];
  /** @type {number[]} */
  const reservedThrough = [];
  /** @type {{lane: number, color: string, row: number, merge: boolean}[]} */
  const nodes = [];
  /** @type {GraphEdge[]} */
  const edges = [];
  /** @type {Map<string, PendingEdge[]>} */
  const waiting = new Map();
  let width = 1;

  /**
   * @param {string} id
   * @param {number} row
   * @param {number} [preferred]
   */
  function assign(id, row, preferred) {
    const existing = active.indexOf(id);
    if (existing >= 0) return existing;
    /** @param {number} index */
    const empty = (index) => !active[index] && (reservedThrough[index] ?? -1) < row;
    let vacancy = 1;
    while (!empty(vacancy)) vacancy++;
    const lane = onSpine(id) ? 0
      : preferred !== undefined && preferred > 0 && empty(preferred) ? preferred
      : vacancy;
    active[lane] = id;
    width = Math.max(width, lane + 1);
    return lane;
  }

  commits.forEach((commit, row) => {
    const lane = assign(commit.id, row);
    const color = LANE_COLORS[lane % LANE_COLORS.length];
    const arriving = waiting.get(commit.id) || [];
    for (const edge of arriving) edges.push({ ...edge, end: row, endLane: lane });
    waiting.delete(commit.id);
    active[lane] = null;
    nodes.push({ lane, color, row, merge: commit.parents.length > 1 });

    commit.parents.forEach((id, parentIndex) => {
      const parentLane = assign(id, row, parentIndex === 0 ? lane : undefined);
      if (parentIndex === 0 && lane > 0 && lane !== parentLane) {
        reservedThrough[lane] = available.get(id) ?? commits.length;
      }
      const edge = {
        row, startLane: lane, endLane: parentLane, merge: parentIndex > 0,
        color: LANE_COLORS[(parentIndex > 0 ? parentLane : lane) % LANE_COLORS.length],
      };
      if (available.has(id)) {
        const queued = waiting.get(id) || [];
        queued.push(edge);
        waiting.set(id, queued);
      } else {
        edges.push({ ...edge, end: commits.length, continuation: true });
      }
    });
  });
  return { nodes, edges, width };
}

/** @param {GraphEdge} edge */
export function edgePath(edge, step = 17) {
  const x = xFor(edge.startLane, step);
  const targetX = xFor(edge.endLane, step);
  const y = edge.row * ROW_HEIGHT + ROW_HEIGHT / 2;
  const targetY = edge.end * ROW_HEIGHT + ROW_HEIGHT / 2;
  const bend = Math.min(targetY - y, ROW_HEIGHT);
  if (x === targetX) return `M${String(x)} ${String(y)}V${String(targetY)}`;
  if (edge.merge) {
    const mid = y + bend / 2;
    return `M${String(x)} ${String(y)}C${String(x)} ${String(mid)} ${String(targetX)} ${String(mid)} ${String(targetX)} ${String(y + bend)}V${String(targetY)}`;
  }
  const mid = targetY - bend / 2;
  return `M${String(x)} ${String(y)}V${String(targetY - bend)}C${String(x)} ${String(mid)} ${String(targetX)} ${String(mid)} ${String(targetX)} ${String(targetY)}`;
}

/** @typedef {{kind: "add" | "del" | "same" | "context", code: string, left: number | string, right: number | string, hunkIndex?: number, lineIndex?: number}} DiffLine */
/** @typedef {{kind: "header", code: string} | {kind: "hunk", code: string, hunkIndex: number} | DiffLine} PatchRow */
/** @param {string} patch */
export function patchRows(patch) {
  let left = 0;
  let right = 0;
  let hunkIndex = -1;
  return patch.replace(/\n$/, "").split("\n").map(/** @returns {PatchRow | null} */ (line, lineIndex) => {
    if (line.startsWith("diff --git ")) return null;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      left = Number(hunk[1]);
      right = Number(hunk[2]);
      return { kind: "hunk", code: line, hunkIndex: ++hunkIndex };
    }
    if (hunkIndex < 0 || line[0] === "\\") return { kind: "header", code: line };
    if (line[0] === "+") return { kind: "add", left: "", right: right++, code: line.slice(1), hunkIndex, lineIndex };
    if (line[0] === "-") return { kind: "del", left: left++, right: "", code: line.slice(1), hunkIndex, lineIndex };
    return { kind: "same", left: left++, right: right++, code: line.slice(1) };
  }).filter((row) => row !== null);
}
