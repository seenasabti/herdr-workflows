import { run, spaces } from "herdr";
import { ordered } from "./graph.js";

// Use the same numbering as Activity, even when ready steps open out of order.
export function stepTabTitle(workflow, step, index = ordered(workflow.steps).findIndex(s => s.id === step.id)) {
  const number = String(index + 1).padStart(2, "0");
  const attempt = step.attempt > 0 ? ` (attempt ${step.attempt + 1})` : "";
  return `${number} · ${step.name.trim()}${attempt} · ${workflow.name.trim()}`.replace(/\s+/g, " ");
}

// Only replace the exact name we generated. A manual rename always wins.
export function renameStepTab(tab, launchName, title) {
  if (!tab || !launchName || tab.name !== launchName) return;
  try { run("tab.rename", { id: tab.id, name: title }); }
  catch (error) {
    // A closed tab or unavailable layout must not interrupt prompt delivery.
    console.log("Could not rename workflow tab", error);
  }
}

// Also cover tabs from earlier versions and a reload just after tab.new.
export function nameOpenStepTabs(runs) {
  const open = new Map(spaces().map(space => [space.id, new Map(space.tabs.map(tab => [tab.id, tab]))]));
  for (const workflow of runs) {
    const tabs = open.get(workflow.space);
    if (!tabs) continue;
    ordered(workflow.steps).forEach((step, index) => {
      const tab = tabs.get(step.tab);
      if (tab && step.terminal) renameStepTab(tab, step.tabName, stepTabTitle(workflow, step, index));
    });
  }
}
