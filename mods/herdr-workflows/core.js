import { exec } from "herdr";
import { completed } from "./graph.js";

// Calls to Herdr Core (`hc`) and Herdr Desktop (`herdr-app`), and how to read their replies.
export const message = e => String(e?.message ?? e);
export const absent = e => e?.kind === "not_found" || /not_found|not found|no such terminal|no terminal/i.test(message(e));
export const parseJson = text => { try { return JSON.parse(text); } catch { return null; } };
export const rejectedWithoutTyping = error => error?.kind === "status_mismatch" && typeof error.hint === "string" && /^nothing was typed[.!]?$/i.test(error.hint.trim());
export function startupOutputUnsettled(error, terminal) {
  if (error?.kind !== "unavailable") return false;
  // Core's generic "unavailable" also covers transport failures. Only this
  // specific pre-paste refusal guarantees that retrying cannot double-send.
  return [terminal, terminal.split("/").pop()].some(id =>
    error.message === `${id} is still starting: its output has not settled`
    && error.hint === `nothing was typed; check hc read ${id}, then retry`);
}
// Core may return a machine-local terminal ID for a request routed to that machine.
export const parentReply = (reply, terminal) => reply && (reply.terminal == null || reply.terminal === terminal
  || terminal?.includes("/") && reply.terminal === terminal.slice(terminal.lastIndexOf("/") + 1));

export async function json(command, args, timeout = 35000, options = {}) {
  const r = await exec(command, args, { ...options, timeout });
  const value = parseJson(r.stdout), diagnostic = parseJson(r.stderr), fault = value?.error ?? diagnostic?.error;
  if (r.code !== 0 || fault) {
    const text = typeof fault?.message === "string" ? fault.message : typeof fault === "string" ? fault : diagnostic ? `${command} failed` : r.stderr || `${command} failed`;
    throw Object.assign(new Error(text), { kind: fault?.kind, hint: fault?.hint, exitCode: r.code });
  }
  if (value == null && r.stdout?.trim() !== "null") throw new Error(r.stderr || r.stdout || `${command} returned no result`);
  return value;
}

export const machineOf = address => address?.includes("/") ? address.slice(0, address.lastIndexOf("/")) : null;
export const addressOn = (machine, address) => machine && address && !address.includes("/") ? `${machine}/${address}` : address;
export const parentOf = terminal => addressOn(machineOf(terminal.address), terminal.parent);
export async function machineTerminals(machine) {
  const all = await json("hc", ["ls", "--all"], 4000, { on: machine });
  if (!Array.isArray(all?.terminals)) throw new Error("Core did not return its agent list.");
  return all.terminals.map(t => ({ ...t, address: addressOn(machine, t.address) }));
}


export async function settledParentTurn(step, completion, current) {
  // Core tracks launch-task delivery as well as child status, so a helper's
  // startup idle cannot be mistaken for the end of its assigned work.
  const group = await json("hc", ["wait", step.terminal, "--children", "all", "--timeout", "1"], 4000);
  if (!current() || !parentReply(group, step.terminal) || !group.ended || group.reason !== "children") return null;
  if (!Array.isArray(group.children)) throw new Error("Core did not report this step’s helper states.");
  if (group.children.some(child => !child.ended || child.reason !== "exit" && !["idle", "done"].includes(child.status))) return null;
  // Even an empty group can follow an auto-removed helper that woke the parent.
  // A newer completed turn needs its own helper check on the next tick.
  const latest = await json("hc", ["wait", step.terminal, "--timeout", "1"], 4000);
  if (!parentReply(latest, step.terminal) || completed(latest, completion.turn)) return null;
  return latest;
}
