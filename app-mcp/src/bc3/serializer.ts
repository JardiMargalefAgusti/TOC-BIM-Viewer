import type { BC3Tree, BC3Concept, BC3MeasurementLine } from "./types";

/**
 * Serialize a BC3Tree back to FIEBDC-3/2016 text format.
 *
 * Reference format (from TCQ-generated BC3):
 *   ~V||FIEBDC-3/2012\DDMMYY|generator||ANSI||2||||
 *   ~K|decimal_config|...|
 *   ~C|CODE\|UNIT|SUMMARY|PRICE\|\||
 *   ~D|PARENT_CODE|CHILD1\factor\yield\CHILD2\factor\yield\...\||
 *   ~T|CODE|description||
 *   ~M|PARENT#\CHILD|POS\| TOTAL|\comment\qty\len\wid\hei\\\\\comment\qty\len\wid\hei\\\\||
 *
 * Measurement detail lines are separated by 5 backslashes (\\\\\).
 * Each line: \comment\units\length\width\height\
 * Last line: \comment\units\length\width\height (no trailing \)
 */
export function serializeBC3(
  tree: BC3Tree,
  /** Map of measurementId → array of IFC GlobalIds to embed in comments */
  bindingGuids?: Map<string, string[]>,
): string {
  const lines: string[] = [];

  // ~V — Version
  const ver = tree.version || "FIEBDC-3/2016";
  lines.push(`~V||${ver}|||ANSI||2||||`);

  // Build parent lookup: childCode → parentCode (for ~M records)
  const parentOf = new Map<string, string>();
  for (const concept of tree.concepts.values()) {
    for (const child of concept.children) {
      parentOf.set(child.code, concept.code);
    }
  }

  // ~C — Concepts
  for (const concept of tree.concepts.values()) {
    const codeSuffix = codeWithSuffix(concept);
    const unit = concept.unit || "";
    const summary = concept.summary || "";
    const price = concept.price !== 0 ? fmtNum(concept.price) : "";
    lines.push(`~C|${codeSuffix}\\|${unit}|${summary}|${price}\\|\\||`);
  }

  // ~D — Decomposition (parent → children)
  for (const concept of tree.concepts.values()) {
    if (concept.children.length === 0) continue;
    const parentSuffix = codeWithSuffix(concept);
    const childEntries = concept.children.map(c => {
      const childSuffix = childCodeWithSuffix(c.code, tree);
      return `${childSuffix}\\${c.factor}\\${fmtNum(c.yield)}`;
    });
    lines.push(`~D|${parentSuffix}|${childEntries.join("\\")}\\||`);
  }

  // ~T — Long text descriptions
  for (const concept of tree.concepts.values()) {
    if (!concept.description) continue;
    const codeSuffix = codeWithSuffix(concept);
    lines.push(`~T|${codeSuffix}|${concept.description}||`);
  }

  // ~M — Measurements
  for (const concept of tree.concepts.values()) {
    if (concept.measurements.length === 0) continue;

    const parent = parentOf.get(concept.code);
    if (!parent) continue; // measurements must have a parent chapter

    const parentConcept = tree.concepts.get(parent);
    if (!parentConcept) continue;

    const parentSuffix = codeWithSuffix(parentConcept);
    const childCode = concept.code;

    // Position (from first measurement, or sequential)
    const position = concept.measurements[0]?.position ?? 1;
    const posStr = String(position).padStart(3, "0");

    // Total = sum of partials
    const total = concept.measurements.reduce((s, m) => s + m.partial, 0);

    // Build detail field matching FIEBDC format exactly.
    // Each measurement line has 6 sub-fields: comment\units\length\width\height\(empty)
    const subfields: string[] = [];
    for (const m of concept.measurements) {
      const comment = buildMeasurementComment(m, bindingGuids);
      subfields.push(comment, fmtNum(m.units), fmtNum(m.length), fmtNum(m.width), fmtNum(m.height), "");
    }
    const details = "\\" + subfields.join("\\");

    lines.push(`~M|${parentSuffix}\\${childCode}|${posStr}\\|${fmtNum(total)}|${details}||`);
  }

  return lines.join("\n") + "\n";
}

/**
 * Encode a string to ISO-8859-1 (latin1) bytes.
 * Characters outside latin1 range are replaced with '?'.
 */
export function encodeToLatin1(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    bytes[i] = code <= 0xff ? code : 0x3f; // '?' for unmappable
  }
  return bytes;
}

// --- Helpers ---

/** Code with FIEBDC suffix: ## for root, # for chapter, nothing for items */
function codeWithSuffix(concept: BC3Concept): string {
  if (concept.type === "root") return `${concept.code}##`;
  if (concept.type === "chapter") return `${concept.code}#`;
  return concept.code;
}

/** Child code in ~D records — chapters get #, items don't */
function childCodeWithSuffix(code: string, tree: BC3Tree): string {
  const c = tree.concepts.get(code);
  if (!c) return code;
  return codeWithSuffix(c);
}

function buildMeasurementComment(
  m: BC3MeasurementLine,
  bindingGuids?: Map<string, string[]>,
): string {
  let comment = m.comment;

  // Inject binding GUIDs if available and not already present in comment
  if (bindingGuids) {
    const guids = bindingGuids.get(m.id);
    if (guids && guids.length > 0) {
      const existingGuids = new Set(m.ifcGuids);
      const newGuids = guids.filter(g => !existingGuids.has(g));
      if (newGuids.length > 0) {
        const guidStr = newGuids.map(g => `#${g}`).join(" ");
        comment = comment ? `${comment} ${guidStr}` : guidStr;
      }
    }
  }

  return comment;
}

function fmtNum(n: number): string {
  if (n === 0) return "";
  const s = n.toFixed(4);
  return s.replace(/\.?0+$/, "") || "0";
}
