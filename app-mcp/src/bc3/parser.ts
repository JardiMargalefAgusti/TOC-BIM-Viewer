import type {
  BC3Tree,
  BC3Concept,
  BC3MeasurementLine,
  BC3ConceptChild,
} from "./types";

/**
 * Parses a BC3 (FIEBDC-3) file content into a structured tree.
 *
 * FIEBDC record format:
 * - Records separated by ~ at start of line
 * - Fields separated by | (pipe)
 * - Subfields separated by \ (backslash)
 * - Records end with ||
 *
 * Code conventions:
 * - Root: CODE## (double hash)
 * - Chapters/Subchapters: CODE# (single hash)
 * - Partidas (work items): CODE (no hash)
 *
 * Key records:
 * - ~V: Version
 * - ~K: Decimal config
 * - ~C: Concept (code\|unit|desc|price\|...)
 * - ~D: Decomposition (parent|child1\factor\type\child2\...)
 * - ~M: Measurements (parent#\partida|pos\| total|\comment\qty\l\w\h\||)
 * - ~T: Long text (code|text||)
 */
export function parseBC3(content: string): BC3Tree {
  const tree: BC3Tree = {
    version: "",
    root: null,
    concepts: new Map(),
    totalConcepts: 0,
    totalMeasurements: 0,
  };

  // Normalize line endings
  const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  // Split into records by ~ at start of lines
  const records = normalized.split(/\n?~/);

  // First pass: ~V and ~C
  for (const record of records) {
    if (!record.trim()) continue;
    const type = record[0];
    const body = record.substring(2).trim(); // skip type char + first |

    if (type === "V") tree.version = parseVersion(body);
    else if (type === "C") parseConcept(body, tree);
  }

  // Second pass: ~D, ~M, ~T
  for (const record of records) {
    if (!record.trim()) continue;
    const type = record[0];
    const body = record.substring(2).trim(); // skip type char + first |

    if (type === "D") parseDecomposition(body, tree);
    else if (type === "M") parseMeasurement(body, tree);
    else if (type === "T") parseText(body, tree);
  }

  classifyConcepts(tree);
  tree.root = findRoot(tree);
  tree.totalConcepts = tree.concepts.size;

  return tree;
}

function parseVersion(body: string): string {
  // After removing "V|", body is "|FIEBDC-3/2016\DDMMYY|..." (extra | because ~V|| has empty first field)
  const fields = body.split("|");
  // Find first non-empty field containing FIEBDC
  for (const f of fields) {
    const trimmed = f.trim();
    if (trimmed && trimmed.includes("FIEBDC")) return trimmed;
    if (trimmed) return trimmed;
  }
  return "unknown";
}

function parseConcept(body: string, tree: BC3Tree): void {
  // ~C|CODE\|UNIT|DESC|PRICE\|...|
  // CODE may end with ## (root), # (chapter), or nothing (partida)
  const fields = body.split("|");
  if (fields.length === 0) return;

  const rawCode = fields[0].replace(/\\+$/, "").trim();
  const code = normalizeCode(rawCode);
  if (!code) return;

  const concept: BC3Concept = {
    code,
    unit: fields.length > 1 ? fields[1].trim() : "",
    summary: fields.length > 2 ? fields[2].trim() : "",
    price: fields.length > 3 ? parseFloat(fields[3].replace(/\\+$/, "").trim()) || 0 : 0,
    description: "",
    children: [],
    measurements: [],
    type: "basic",
  };

  tree.concepts.set(code, concept);
}

function parseDecomposition(body: string, tree: BC3Tree): void {
  // ~D|PARENT|CHILD1\factor\type\CHILD2\factor\type\...|
  const fields = body.split("|");
  if (fields.length < 2) return;

  const parentCode = normalizeCode(fields[0]);
  const parent = tree.concepts.get(parentCode);
  if (!parent) return;

  const childParts = fields[1].split("\\");

  // Children are in groups of 3: code, factor, type
  for (let i = 0; i < childParts.length; i += 3) {
    const childCode = normalizeCode(childParts[i]);
    if (!childCode) continue;

    const child: BC3ConceptChild = {
      code: childCode,
      factor: parseFloat(childParts[i + 1]) || 1,
      yield: parseFloat(childParts[i + 2]) || 1,
    };

    parent.children.push(child);
  }
}

function parseMeasurement(body: string, tree: BC3Tree): void {
  // FIEBDC ~M format:
  // ~M|PARENT#\PARTIDA|POS\| TOTAL|\comment\qty\largo\ancho\alto\||
  //
  // After split by |:
  // [0]: "PARENT#\PARTIDA"  (or "PARENT##\PARTIDA")
  // [1]: "POS\"
  // [2]: " TOTAL"
  // [3]: "\comment\qty\largo\ancho\alto\" (measurement detail lines)
  //       Multiple lines separated by \\\\\ (5 backslashes)
  // [4+]: empty fields / trailing ||

  const fields = body.split("|");
  if (fields.length < 3) return;

  // Field 0: parent\child codes
  const codePart = fields[0];
  const codeSlashIdx = codePart.indexOf("\\");
  let parentRaw: string, childRaw: string;

  if (codeSlashIdx >= 0) {
    parentRaw = codePart.substring(0, codeSlashIdx);
    childRaw = codePart.substring(codeSlashIdx + 1);
  } else {
    parentRaw = codePart;
    childRaw = "";
  }

  const parentCode = normalizeCode(parentRaw);
  const childCode = normalizeCode(childRaw);

  // Attach to the partida (child) concept, or parent if child not found
  const concept = tree.concepts.get(childCode) || tree.concepts.get(parentCode);
  if (!concept) return;

  // Field 1: position number (with trailing \)
  const position = parseInt(fields[1].replace(/\\+$/, "").trim()) || 1;

  // Field 2: total quantity
  const totalQty = parseFloat(fields[2].trim()) || 0;

  // Field 3+: measurement detail lines
  // Join all remaining non-empty fields back (in case | exists inside details)
  let detailData = "";
  for (let i = 3; i < fields.length; i++) {
    const f = fields[i];
    if (f === "" && fields[i + 1] === "") break; // stop at ||
    detailData += (detailData ? "|" : "") + f;
  }

  detailData = detailData.replace(/\|+$/, "").trim();

  if (!detailData) {
    // No detail lines — create a single measurement with the total
    const line: BC3MeasurementLine = {
      id: `${concept.code}:${concept.measurements.length}`,
      conceptCode: concept.code,
      position,
      comment: "",
      units: totalQty,
      length: 0,
      width: 0,
      height: 0,
      partial: totalQty,
      ifcGuids: [],
      ifcGuidPrefixes: [],
      revitIds: [],
    };
    concept.measurements.push(line);
    tree.totalMeasurements++;
    return;
  }

  // Split detail into individual measurement lines
  // Lines are separated by 5 backslashes: \\\\\
  // Each line format: \comment\qty\largo\ancho\alto\
  const lineSegments = detailData.split("\\\\\\\\\\");

  for (const segment of lineSegments) {
    if (!segment.trim()) continue;

    // Split by single backslash, removing empty leading/trailing
    const parts = segment.split("\\");

    // Filter out empty strings and collect meaningful parts
    const meaningful: string[] = [];
    for (const p of parts) {
      if (p.trim() !== "" || meaningful.length > 0) {
        meaningful.push(p.trim());
      }
    }

    // Remove trailing empties
    while (meaningful.length > 0 && meaningful[meaningful.length - 1] === "") {
      meaningful.pop();
    }

    if (meaningful.length === 0) continue;

    // Standard FIEBDC format: comment, qty, largo, ancho, alto
    const comment = meaningful[0] || "";

    // --- GUID / ID Extraction from comment ---
    // Four patterns are supported (tried in order):
    //
    // 1a) Full 22-char IFC GlobalId with # prefix (standard BC3/IFC export):
    //     "IFCFOOTING #3sxfZHTJf7MxPUBZyMbEyv"
    //
    // 1b) Full 22-char IFC GlobalId WITHOUT # prefix (app-added measurements):
    //     "IfcSlab 3Eez9csMTDS9RbCcGre$TH"
    //     Matched as a 22-char word-bounded alphanumeric+_$ string
    //
    // 2) Truncated 8-char GlobalId prefix (ECOB5D exporter):
    //     "Muro básico:Muro Estructural...:716891 #1F2cD3Q$"
    //
    // 3) Revit Element ID (numeric, 5-8 digits, precedes the #):
    //     "Barandilla:Barrotes redondos:1147447 #2hbiSQ7o"

    // 1a) Full 22-char GUIDs with # prefix
    const ifcGuids: string[] = [];
    const guidMatches = comment.matchAll(/#([0-9A-Za-z_$]{22})/g);
    for (const match of guidMatches) {
      ifcGuids.push(match[1]);
    }

    // 1b) Full 22-char GUIDs WITHOUT # prefix (standalone word boundary)
    // Only if no #-prefixed GUIDs found. Matches 22-char strings at word boundaries
    // containing IFC base64 charset characters.
    if (ifcGuids.length === 0) {
      const noHashMatches = comment.matchAll(/(?:^|[\s:])([0-9A-Za-z_$]{22})(?=[\s,;|]|$)/g);
      for (const match of noHashMatches) {
        // Validate it looks like a real GUID (contains mix of letters+digits, not a plain word)
        const candidate = match[1];
        if (/\d/.test(candidate) && /[A-Za-z]/.test(candidate)) {
          ifcGuids.push(candidate);
        }
      }
    }

    // 2) 8-char truncated GUID prefixes (only if no full GUIDs found for this line)
    const ifcGuidPrefixes: string[] = [];
    if (ifcGuids.length === 0) {
      const prefixMatches = comment.matchAll(/#([0-9A-Za-z_$]{8})(?![0-9A-Za-z_$])/g);
      for (const match of prefixMatches) {
        ifcGuidPrefixes.push(match[1]);
      }
    }

    // 3) Revit Element IDs (numeric, always extracted when present)
    const revitIds: string[] = [];
    const revitIdMatches = comment.matchAll(/[: ](\d{5,8}) #/g);
    for (const match of revitIdMatches) {
      revitIds.push(match[1]);
    }

    const units = meaningful.length > 1 ? parseFloat(meaningful[1]) || 0 : 0;
    const length = meaningful.length > 2 ? parseFloat(meaningful[2]) || 0 : 0;
    const width = meaningful.length > 3 ? parseFloat(meaningful[3]) || 0 : 0;
    const height = meaningful.length > 4 ? parseFloat(meaningful[4]) || 0 : 0;

    // Compute partial: qty * (largo if nonzero else 1) * (ancho if nonzero else 1) * (alto if nonzero else 1)
    let partial = units;
    if (length !== 0) partial *= length;
    if (width !== 0) partial *= width;
    if (height !== 0) partial *= height;

    const measurementIndex = concept.measurements.length;
    const line: BC3MeasurementLine = {
      id: `${concept.code}:${measurementIndex}`,
      conceptCode: concept.code,
      position,
      comment,
      units,
      length,
      width,
      height,
      partial,
      ifcGuids,
      ifcGuidPrefixes,
      revitIds,
    };

    concept.measurements.push(line);
    tree.totalMeasurements++;
  }
}

function parseText(body: string, tree: BC3Tree): void {
  // ~T|CODE|text||
  const fields = body.split("|");
  if (fields.length < 2) return;

  const code = normalizeCode(fields[0]);
  const concept = tree.concepts.get(code);
  if (!concept) return;

  concept.description = fields[1] || "";
}

/**
 * Normalize a code: strip trailing # and ## for lookup, but use original for type detection.
 * Codes are stored WITHOUT # suffixes.
 * - PROY## → PROY (root)
 * - 01#    → 01   (chapter)
 * - 01.01  → 01.01 (partida)
 */
function normalizeCode(raw: string): string {
  return raw.replace(/#+$/, "").replace(/\\+$/, "").trim();
}

function classifyConcepts(tree: BC3Tree): void {
  const childCodes = new Set<string>();

  for (const concept of tree.concepts.values()) {
    for (const child of concept.children) {
      childCodes.add(child.code);
    }
  }

  for (const concept of tree.concepts.values()) {
    if (!childCodes.has(concept.code) && concept.children.length > 0) {
      // Not referenced as a child and has children → project root (## suffix)
      concept.type = "root";
    } else if (concept.children.length > 0) {
      // Any non-root concept with children is a chapter (# suffix in FIEBDC)
      concept.type = "chapter";
    } else {
      // Leaf concept (partida/unit price) — no suffix in FIEBDC
      concept.type = "basic";
    }
  }
}

function hasGrandchildren(concept: BC3Concept, tree: BC3Tree): boolean {
  for (const child of concept.children) {
    const childConcept = tree.concepts.get(child.code);
    if (childConcept && childConcept.children.length > 0) {
      return true;
    }
  }
  return false;
}

function findRoot(tree: BC3Tree): BC3Concept | null {
  for (const concept of tree.concepts.values()) {
    if (concept.type === "root") return concept;
  }

  const allChildCodes = new Set<string>();
  for (const concept of tree.concepts.values()) {
    for (const child of concept.children) {
      allChildCodes.add(child.code);
    }
  }

  for (const concept of tree.concepts.values()) {
    if (!allChildCodes.has(concept.code) && concept.children.length > 0) {
      return concept;
    }
  }

  const first = tree.concepts.values().next();
  return first.done ? null : first.value;
}

/**
 * Decode a BC3 buffer, handling ISO-8859-1 encoding (standard for FIEBDC).
 */
export function decodeBC3Buffer(buffer: ArrayBuffer): string {
  // Try UTF-8 first
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  try {
    return utf8.decode(buffer);
  } catch {
    // Fallback to ISO-8859-1 (FIEBDC standard)
    const iso = new TextDecoder("iso-8859-1");
    return iso.decode(buffer);
  }
}
