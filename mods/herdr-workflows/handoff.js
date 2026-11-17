// The prompt describes the prefix and tag separately, so an echoed prompt can
// never be mistaken for an agent's completed handoff in terminal history.
export function handoffTag(run, step, phase) {
  let hash = 2166136261;
  for (const c of `${run.id}/${step.id}/${step.attempt}/${phase}`) hash = Math.imul(hash ^ c.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36);
}
export const inlineHandoffInstruction = tag => [
  `Handoff tag: ${JSON.stringify(tag)}`,
  'In your final reply, surround the handoff with two delimiter lines: "HERDR_HANDOFF_BEGIN_" followed immediately by the tag, and "HERDR_HANDOFF_END_" followed immediately by the tag.',
  "Put only the delimiter on each delimiter line. Return these generated workflow notes as text; the Workflows panel saves them outside the project. Do not create a separate file for these automatic notes."
].join("\n");
export function extractHandoff(output, tag) {
  const lines = String(output).replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "").split(/\r?\n/);
  const marker = line => line.trim().replace(/^[•›]\s*/, "").replace(/^`+|`+$/g, "").trim();
  const begin = `HERDR_HANDOFF_BEGIN_${tag}`, end = `HERDR_HANDOFF_END_${tag}`;
  // Native terminal reads preserve visual wrapping. Reassemble only standalone
  // marker fragments, never prose, so an echoed instruction still cannot match.
  const markerEnd = (first, expected) => {
    let value = marker(lines[first]);
    if (!value.startsWith("HERDR_") || !expected.startsWith(value)) return -1;
    for (let last = first; last < Math.min(lines.length, first + 4); last++) {
      if (last !== first) value += marker(lines[last]);
      if (value === expected) return last;
      if (!expected.startsWith(value)) break;
    }
    return -1;
  };
  for (let last = lines.length - 1; last >= 0; last--) if (markerEnd(last, end) >= last) {
    for (let first = last - 1; first >= 0; first--) {
      const after = markerEnd(first, begin);
      if (after >= first && after < last) return lines.slice(after + 1, last).join("\n").trim() || null;
    }
  }
  return null;
}
