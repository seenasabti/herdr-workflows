function formatPromptPreview(summary) {
  if (!summary) return "No prompt available";
  const text = summary.replace(/\s+/g, " ").trim();
  const chars = Array.from(text);
  if (chars.length <= 180) return `TL;DR · ${text}`;
  const prefix = chars.slice(0, 179).join("");
  const lastSpace = prefix.lastIndexOf(" ");
  const excerpt = chars[179] === " " || lastSpace < 0 ? prefix : prefix.slice(0, lastSpace);
  return `TL;DR · ${excerpt.trimEnd()}…`;
}

export function promptPreviews(steps) {
  const previews = new Map(), legacy = new Map(), counts = new Map();
  for (const step of steps) {
    const text = (step.prompt ?? "").trim();
    const heading = /^tl;?dr:[ \t]*(.*)/i.exec(text);
    if (heading?.[1].trim()) {
      previews.set(step.id, formatPromptPreview(heading[1]));
      continue;
    }
    const body = text.slice(heading?.[0].length ?? 0).trim();
    const sentences = body.split(/(?<=[.!?])\s+|\n\s*\n/);
    legacy.set(step.id, sentences);
    for (const sentence of new Set(sentences)) counts.set(sentence, (counts.get(sentence) ?? 0) + 1);
  }
  // Older skill prompts often start with the same project brief in every step.
  for (const [id, sentences] of legacy) {
    const summary = sentences.find(sentence => counts.get(sentence) === 1) ?? sentences[0];
    previews.set(id, formatPromptPreview(summary));
  }
  return previews;
}
