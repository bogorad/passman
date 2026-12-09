import type { BrokerRequest, BrokerResponse } from '../contracts/broker.js';
import { MAX_MAPPING_PAGES } from '../contracts/broker.js';
import { parseRuleDefinition, type MappingStore, type RuleDefinition, type StoredMapping } from '../rules/index.js';

type RequestBody = BrokerRequest extends infer R ? R extends BrokerRequest ? Omit<R, 'version' | 'requestId'> : never : never;

/** Field mappings kept by the broker. The file lives in the broker state
 * directory, so it stays when the extension is removed or loaded again. Only
 * normal profiles use it. A private context has no broker mappings: the worker
 * keeps those in session storage, as before. */
export class BrokerMappings implements MappingStore {
  constructor(private readonly call: (body: RequestBody) => Promise<BrokerResponse>) {}

  async inspect(privateContext: boolean, origin?: string): Promise<StoredMapping[]> {
    if (privateContext) return [];
    const result: StoredMapping[] = [];
    const ids = new Set<string>();
    let after: string | undefined;
    for (let page = 0; page < MAX_MAPPING_PAGES; page++) {
      const response = await this.call({ type: 'native-mappings-list', ...(origin === undefined ? {} : { origin }), ...(after === undefined ? {} : { after }) });
      if (response.type !== 'native-mappings') throw new Error(response.type === 'native-error' ? response.code : 'mappings-unavailable');
      for (const item of response.items) {
        const definition = parseRuleDefinition(item);
        if (ids.has(definition.id)) throw new TypeError('duplicate mapping id');
        ids.add(definition.id);
        result.push({ definition, privateContext: false });
      }
      if (response.next === null) return result;
      if (after !== undefined && response.next <= after) throw new Error('mappings-unavailable');
      after = response.next;
    }
    throw new Error('mappings-unavailable');
  }

  async save(definition: RuleDefinition, privateContext: boolean): Promise<void> {
    if (privateContext) throw new TypeError('private context has no broker mappings');
    await this.put(parseRuleDefinition(definition));
  }

  async remove(id: string, privateContext: boolean): Promise<void> {
    if (privateContext) return;
    const response = await this.call({ type: 'native-mapping-delete', mappingId: id });
    if (response.type !== 'native-mapping-deleted') throw new Error(response.type === 'native-error' ? response.code : 'mappings-unavailable');
  }

  async disable(id: string, privateContext: boolean): Promise<void> {
    if (privateContext) return;
    const found = (await this.inspect(false)).find((entry) => entry.definition.id === id);
    if (found) await this.put({ ...found.definition, enabled: false });
  }

  private async put(definition: RuleDefinition): Promise<void> {
    const response = await this.call({ type: 'native-mapping-put', mapping: definition as unknown as Readonly<Record<string, unknown>> });
    if (response.type !== 'native-mapping-saved') throw new Error(response.type === 'native-error' ? response.code : 'mappings-unavailable');
  }
}
