// ─── Local GGUF model registry ────────────────────────────────────────────
// Registering a model file here only records its metadata + estimates —
// it does NOT run the model. Execution needs an engine: a local
// OpenAI-compatible server (llama.cpp/Atomic Chat/LM Studio/Termux) or,
// later, the APK's native runtime. See docs/LOCAL_INFERENCE.md.

export interface LocalModel {
  id: string;
  fileName: string;
  sizeBytes: number;
  paramsB: number | null;
  quant: string | null;
  estRamGB: number;
  fitsNote: string;
  addedAt: number;
}

export function parseGgufFilename(fileName: string): { paramsB: number | null; quant: string | null } {
  const lower = fileName.toLowerCase();
  const paramsMatch = lower.match(/(\d+(?:\.\d+)?)\s*b(?:\.gguf|[-_]|$)/);
  const paramsB = paramsMatch ? Number(paramsMatch[1]) : null;
  const quantMatch =
    lower.match(/\b(q\d(?:_[a-z]\d+)?(?:_[a-z])?|iq\d(?:_[a-z])?|f16|f32|bf16)\b/) ??
    lower.match(/(q4_k_m|q4_k_s|q5_k_m|q5_k_s|q6_k|q8_0|q3_k_m|q2_k)/);
  return { paramsB, quant: quantMatch?.[1] ?? null };
}

/**
 * Rough resident-memory estimate: weights + ~25% runtime/KV-cache overhead
 * + 0.3 GB runtime baseline. Deliberately simple and labelled an estimate —
 * real usage depends on context length and threads.
 */
export function estimateRamGB(sizeBytes: number): number {
  return sizeBytes / 1e9 * 1.25 + 0.3;
}

export function fitsNote(estRamGB: number, deviceRamGB = 6): string {
  if (estRamGB <= deviceRamGB * 0.55) return `Comfortable on a ${deviceRamGB} GB phone (est. ${estRamGB.toFixed(1)} GB).`;
  if (estRamGB <= deviceRamGB * 0.8) return `Borderline on a ${deviceRamGB} GB phone (est. ${estRamGB.toFixed(1)} GB) — use short context, expect heat.`;
  return `Too large to run comfortably on a ${deviceRamGB} GB phone (est. ${estRamGB.toFixed(1)} GB resident). Pick a smaller quantisation.`;
}

export function describeLocalModel(id: string, fileName: string, sizeBytes: number, now = Date.now()): LocalModel {
  const { paramsB, quant } = parseGgufFilename(fileName);
  const estRamGB = estimateRamGB(sizeBytes);
  return {
    id,
    fileName,
    sizeBytes,
    paramsB,
    quant,
    estRamGB: Math.round(estRamGB * 10) / 10,
    fitsNote: fitsNote(estRamGB),
    addedAt: now,
  };
}
