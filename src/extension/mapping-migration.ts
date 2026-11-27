import { parseMappings, type RuleDefinition } from '../rules/index.js';

export interface MigrationPorts {
  /** The raw value of the old Chrome storage key. */
  read(): Promise<unknown>;
  /** Remove the old key. Called only after every mapping is in the broker. */
  clear(): Promise<void>;
  /** Store one mapping in the broker. Throws an Error with the broker code when it fails. */
  put(definition: RuleDefinition): Promise<void>;
}
/** The broker refuses these. Retrying never helps, so the entry is dropped. */
const PERMANENT = new Set(['invalid-request', 'mappings-full']);

/** One-time move of the mappings from Chrome storage to the broker. It runs on
 * the first connect of a normal profile. It clears the old key only when every
 * entry is stored or permanently refused. A temporary failure keeps the old key
 * for the next connect. Private-context entries cannot exist in local storage and
 * are dropped. A value that does not parse is left alone. */
export async function migrateMappings(ports: MigrationPorts): Promise<{ moved: number; dropped: number; cleared: boolean }> {
  const raw = await ports.read();
  if (raw === undefined) return { moved: 0, dropped: 0, cleared: false };
  const entries = parseMappings(raw);
  let moved = 0, dropped = 0;
  for (const entry of entries) {
    if (entry.privateContext) { dropped++; continue; }
    try { await ports.put(entry.definition); moved++; }
    catch (error) {
      if (error instanceof Error && PERMANENT.has(error.message)) { dropped++; continue; }
      return { moved, dropped, cleared: false };
    }
  }
  await ports.clear();
  return { moved, dropped, cleared: true };
}
