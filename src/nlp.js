const STOPWORDS = new Set([
  'the', 'is', 'at', 'which', 'on', 'and', 'a', 'an', 'in', 'of', 'to', 'for',
  'with', 'by', 'from', 'as', 'are', 'was', 'were', 'be', 'been', 'has', 'have',
  'this', 'that', 'it', 'its', 'near', 'around', 'every', 'again', 'even', 'though',
  'very', 'into', 'out', 'off', 'over', 'under', 'due', 'after', 'before',
]);

const CONCEPT_SYNONYMS = {
  pothole: 'road_cavity',
  potholes: 'road_cavity',
  crater: 'road_cavity',
  craters: 'road_cavity',
  cave: 'road_cavity',
  sunk: 'road_cavity',
  subsidence: 'road_cavity',
  rut: 'road_cavity',
  ruts: 'road_cavity',
  asphalt: 'road_surface',
  road: 'road_surface',
  lane: 'road_surface',
  trench: 'road_surface',
  gravel: 'road_surface',
  patch: 'road_surface',
  patchwork: 'road_surface',
  leak: 'water_leak',
  leaking: 'water_leak',
  seepage: 'water_leak',
  seeping: 'water_leak',
  oozing: 'water_leak',
  burst: 'water_leak',
  pipe: 'water_pipe',
  pipeline: 'water_pipe',
  main: 'water_pipe',
  valve: 'water_pipe',
  water: 'water_supply',
  pressure: 'water_pressure',
  trickle: 'water_pressure',
  muddy: 'water_quality',
  turbid: 'water_quality',
  drain: 'drainage_network',
  drains: 'drainage_network',
  drainage: 'drainage_network',
  culvert: 'drainage_network',
  sewer: 'drainage_network',
  manhole: 'drainage_network',
  catchpit: 'drainage_network',
  grate: 'drainage_network',
  overflow: 'drainage_block',
  overflowing: 'drainage_block',
  choked: 'drainage_block',
  blocked: 'drainage_block',
  waterlogging: 'drainage_block',
  flooding: 'drainage_block',
  stagnant: 'drainage_block',
  silt: 'drainage_block',
  streetlight: 'lighting_asset',
  streetlights: 'lighting_asset',
  lamp: 'lighting_asset',
  lamps: 'lighting_asset',
  pole: 'lighting_asset',
  poles: 'lighting_asset',
  led: 'lighting_asset',
  bulb: 'lighting_asset',
  bulbs: 'lighting_asset',
  dark: 'lighting_outage',
  blackout: 'lighting_outage',
  flicker: 'lighting_outage',
  feeder: 'lighting_feeder',
  contactor: 'lighting_feeder',
  voltage: 'lighting_feeder',
  garbage: 'solid_waste',
  waste: 'solid_waste',
  trash: 'solid_waste',
  bin: 'solid_waste',
  bins: 'solid_waste',
  compactor: 'solid_waste',
  tipper: 'solid_waste',
};

const DEPARTMENT_CONCEPTS = {
  'Roads & Civil': ['road_cavity', 'road_surface', 'trench', 'pothole', 'asphalt', 'bridge'],
  'Water Supply': ['water_leak', 'water_pipe', 'water_supply', 'water_pressure', 'water_quality', 'pump'],
  'Stormwater & Drainage': ['drainage_network', 'drainage_block', 'manhole', 'culvert', 'rain', 'leaves'],
  'Street Lighting': ['lighting_asset', 'lighting_outage', 'lighting_feeder', 'night', 'evening'],
  'Solid Waste': ['solid_waste', 'footpath', 'smell', 'collection', 'eateries'],
};

/**
 * Normalizes raw civic complaint text into tokens and canonical civic concepts.
 */
export function extractCivicFeatures(text) {
  const cleaned = (text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const rawTokens = cleaned
    .split(' ')
    .filter((tok) => tok.length > 2 && !STOPWORDS.has(tok));

  const tokens = [];
  const concepts = new Set();

  for (const tok of rawTokens) {
    tokens.push(tok);
    if (CONCEPT_SYNONYMS[tok]) {
      concepts.add(CONCEPT_SYNONYMS[tok]);
    }
  }

  for (let i = 0; i < rawTokens.length - 1; i++) {
    tokens.push(`${rawTokens[i]}_${rawTokens[i + 1]}`);
  }

  return {
    tokens: Array.from(new Set(tokens)),
    concepts: Array.from(concepts),
  };
}

function buildClusterDocument(cluster) {
  return `${cluster.title} ${cluster.symptomSummary} ${cluster.systemicRootCause} ${(cluster.keywords || []).join(' ')}`;
}

/**
 * Computes cosine + civic-concept similarity between an incoming complaint and existing root-cause clusters.
 */
export function analyzeComplaintSimilarity({ text, wardId, departmentHint, clusters }) {
  const inputFeatures = extractCivicFeatures(text);
  const inputSet = new Set([...inputFeatures.tokens, ...inputFeatures.concepts]);

  // Predict department if Auto-Detect
  let predictedDepartment = departmentHint;
  if (!departmentHint || departmentHint === 'Auto-Detect') {
    let bestDept = 'Roads & Civil';
    let bestDeptScore = -1;
    for (const [dept, markers] of Object.entries(DEPARTMENT_CONCEPTS)) {
      let score = 0;
      for (const marker of markers) {
        if (inputSet.has(marker)) score += 2;
      }
      if (score > bestDeptScore) {
        bestDeptScore = score;
        bestDept = dept;
      }
    }
    predictedDepartment = bestDept;
  }

  const scored = clusters.map((cluster) => {
    const docFeatures = extractCivicFeatures(buildClusterDocument(cluster));
    const docSet = new Set([...docFeatures.tokens, ...docFeatures.concepts]);

    let tokenOverlap = 0;
    const matchedConcepts = [];

    for (const tok of inputFeatures.tokens) {
      if (docSet.has(tok)) tokenOverlap += 1;
    }

    for (const concept of inputFeatures.concepts) {
      if (docFeatures.concepts.includes(concept)) {
        tokenOverlap += 2.2;
        matchedConcepts.push(concept);
      }
    }

    const denom = Math.sqrt(Math.max(1, inputSet.size) * Math.max(1, docSet.size));
    let cosineLike = tokenOverlap / denom;

    // Ward proximity boost when grievance originates in same municipal ward
    const sameWard = wardId && cluster.wardId === wardId;
    if (sameWard && tokenOverlap > 0) {
      cosineLike += 0.24;
    }

    // Department alignment boost
    if (cluster.department === predictedDepartment && tokenOverlap > 0) {
      cosineLike += 0.1;
    }

    const similarityPct = Math.min(97, Math.max(8, Math.round(cosineLike * 100)));

    return {
      cluster,
      similarityPct,
      sameWard,
      matchedConcepts: Array.from(new Set(matchedConcepts)),
    };
  });

  scored.sort((a, b) => b.similarityPct - a.similarityPct);
  const best = scored[0];

  let classification = 'Isolated New Incident';
  let riskTone = 'nominal';
  if (best && best.similarityPct >= 62) {
    classification = 'Repeat Pattern Detected';
    riskTone = 'critical';
  } else if (best && best.similarityPct >= 42) {
    classification = 'Emerging Systemic Match';
    riskTone = 'warning';
  }

  return {
    classification,
    riskTone,
    predictedDepartment:
      best && best.similarityPct >= 62 ? best.cluster.department : predictedDepartment,
    bestMatch: best,
    alternateMatches: scored.slice(1, 3),
    extractedConcepts: inputFeatures.concepts,
    extractedTokens: inputFeatures.tokens.filter((t) => !t.includes('_')).slice(0, 8),
  };
}
