// Export or delete everything this site keeps in the browser (DPDP rights: access and erasure of local data).
const mine = (k) => k.startsWith("hastavani-") || k.startsWith("isl-bridge-");
export function ownKeys(st = globalThis.localStorage) {
  const out = [];
  try { for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k && mine(k)) out.push(k); } } catch { /* blocked */ }
  return out.sort();
}
export function exportAll(st = globalThis.localStorage) {
  const data = {};
  for (const k of ownKeys(st)) { const v = st.getItem(k); try { data[k] = JSON.parse(v); } catch { data[k] = v; } }
  return JSON.stringify({ format: "hastavani-data-export-v1", exportedAt: new Date().toISOString(), data }, null, 1);
}
/** removes every key this site wrote (this includes the consent choice) and returns how many were removed */
export function deleteAll(st = globalThis.localStorage) {
  const keys = ownKeys(st);
  for (const k of keys) { try { st.removeItem(k); } catch { /* ignore */ } }
  return keys.length;
}
