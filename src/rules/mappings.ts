import { parseRuleDefinition, type RuleDefinition } from "./site-rules.js";

export interface StoredMapping {
  readonly definition: RuleDefinition;
  readonly privateContext: boolean;
}

/** Only extension-owned storage belongs here. The worker owns the profile and
 * sender boundary; page messages cannot select a store or confirm a write. */
export interface MappingStorage {
  read(): Promise<unknown>;
  write(mappings: readonly StoredMapping[]): Promise<void>;
}

function parseMappings(value: unknown): StoredMapping[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw new TypeError("invalid mapping collection");
  const ids = new Set<string>();
  return value.map((entry: unknown): StoredMapping => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new TypeError("invalid mapping");
    const v = entry as Record<string, unknown>;
    if (Object.keys(v).some((key) => key !== "definition" && key !== "privateContext") || typeof v.privateContext !== "boolean") throw new TypeError("invalid mapping metadata");
    const definition = parseRuleDefinition(v.definition);
    if (ids.has(definition.id)) throw new TypeError("duplicate mapping id");
    ids.add(definition.id);
    return { definition, privateContext: v.privateContext };
  });
}

/** Stores only strict selector/fingerprint data, never values or page markup.
 * One repository instance per worker serializes updates to avoid lost deletes.
 * Saving is called after confirmation on a browser-owned UI surface. */
export class MappingRepository {
  #queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly storage: MappingStorage) {}

  async inspect(privateContext: boolean): Promise<StoredMapping[]> {
    await this.#queue;
    return parseMappings(await this.storage.read()).filter((entry) => entry.privateContext === privateContext);
  }

  #update(transform: (mappings: StoredMapping[]) => StoredMapping[]): Promise<void> {
    const result = this.#queue.then(async () => {
      const next = parseMappings(transform(parseMappings(await this.storage.read())));
      await this.storage.write(next);
    });
    this.#queue = result.catch(() => undefined);
    return result;
  }

  save(definition: RuleDefinition, privateContext: boolean): Promise<void> {
    const parsed = parseRuleDefinition(definition);
    return this.#update((mappings) => {
      const existing = mappings.find((entry) => entry.definition.id === parsed.id);
      if (existing && existing.privateContext !== privateContext) throw new TypeError("mapping context mismatch");
      return [...mappings.filter((entry) => entry.definition.id !== parsed.id), { definition: parsed, privateContext }];
    });
  }

  remove(id: string, privateContext: boolean): Promise<void> {
    return this.#update((mappings) => mappings.filter((entry) => entry.definition.id !== id || entry.privateContext !== privateContext));
  }

  disable(id: string, privateContext: boolean): Promise<void> {
    return this.#update((mappings) => mappings.map((entry) =>
      entry.definition.id === id && entry.privateContext === privateContext
        ? { ...entry, definition: { ...entry.definition, enabled: false } } : entry));
  }
}
