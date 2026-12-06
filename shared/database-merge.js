import { normalizeLegacyDatabase } from "./database-schema.js";

function sameValue(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function mergeRecord(base = {}, local = {}, remote = {}) {
  const merged = {};
  const keys = new Set([
    ...Object.keys(base || {}),
    ...Object.keys(local || {}),
    ...Object.keys(remote || {})
  ]);
  for (const key of keys) {
    const localChanged = !sameValue(local?.[key], base?.[key]);
    const source = localChanged ? local : remote;
    if (source && Object.prototype.hasOwnProperty.call(source, key)) {
      merged[key] = source[key];
    }
  }
  return merged;
}

function mergeEntityArray(baseRows = [], localRows = [], remoteRows = []) {
  const baseById = new Map(baseRows.map((row) => [row.id, row]));
  const localById = new Map(localRows.map((row) => [row.id, row]));
  const remoteById = new Map(remoteRows.map((row) => [row.id, row]));
  const ids = [...new Set([...localRows.map((row) => row.id), ...remoteRows.map((row) => row.id)])];
  const merged = [];

  for (const id of ids) {
    const base = baseById.get(id);
    const local = localById.get(id);
    const remote = remoteById.get(id);

    if (!base) {
      if (local && remote) merged.push({ ...remote, ...local });
      else if (local || remote) merged.push(local || remote);
      continue;
    }

    // An explicit local deletion wins over a concurrent remote modification.
    if (!local) continue;
    if (!remote) {
      if (!sameValue(local, base)) merged.push(local);
      continue;
    }
    merged.push(mergeRecord(base, local, remote));
  }
  return merged;
}

/**
 * Three-way merge for concurrent local edits and server-side Telegram updates.
 * Local wins when both sides changed the same field; independent changes merge.
 * New entities from either side are preserved.
 */
export function mergeDatabaseSnapshots(baseValue, localValue, remoteValue) {
  const base = baseValue || remoteValue || {};
  const local = localValue || remoteValue || {};
  const remote = remoteValue || baseValue || {};
  const merged = mergeRecord(base, local, remote);

  for (const key of ["suppliers", "offers", "purchases"]) {
    merged[key] = mergeEntityArray(
      Array.isArray(base[key]) ? base[key] : [],
      Array.isArray(local[key]) ? local[key] : [],
      Array.isArray(remote[key]) ? remote[key] : []
    );
  }
  return normalizeLegacyDatabase(merged);
}
