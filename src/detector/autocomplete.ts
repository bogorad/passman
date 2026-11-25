import type { AutocompleteMetadata } from '../contracts/index.js';

// HTML autofill detail tokens. These are grammar names, not role heuristics.
const details = new Set(('name honorific-prefix given-name additional-name family-name honorific-suffix nickname username new-password current-password one-time-code organization-title organization street-address address-line1 address-line2 address-line3 address-level4 address-level3 address-level2 address-level1 country country-name postal-code cc-name cc-given-name cc-additional-name cc-family-name cc-number cc-exp cc-exp-month cc-exp-year cc-csc cc-type transaction-currency transaction-amount language bday bday-day bday-month bday-year sex url photo tel tel-country-code tel-national tel-area-code tel-local tel-local-prefix tel-local-suffix tel-extension email impp').split(' '));
const contacts = new Set(['home', 'work', 'mobile', 'fax', 'pager']);
const contactDetails = new Set(['tel', 'tel-country-code', 'tel-national', 'tel-area-code', 'tel-local', 'tel-local-prefix', 'tel-local-suffix', 'tel-extension', 'email', 'impp']);

/** Parse ordered HTML tokens. Invalid input never acquires valid semantics. */
export function parseAutocomplete(value: string | null): AutocompleteMetadata {
  const invalid = { valid: false, section: null, detail: null, webauthn: false } as const;
  if ((value?.length ?? 0) > 512) return invalid;
  const tokens = (value ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!tokens.length) return invalid;
  if (tokens.length === 1 && (tokens[0] === 'on' || tokens[0] === 'off')) {
    return { valid: true, section: null, detail: null, webauthn: false };
  }
  let index = 0;
  let section: string | null = null;
  if (tokens[index]?.startsWith('section-')) {
    if (tokens[index]!.length <= 8) return invalid;
    section = tokens[index++]!;
  }
  if (tokens[index] === 'shipping' || tokens[index] === 'billing') index++;
  const contact = contacts.has(tokens[index] ?? '');
  if (contact) index++;
  const detail = tokens[index++];
  if (!detail || !details.has(detail) || (contact && !contactDetails.has(detail))) return invalid;
  const webauthn = tokens[index] === 'webauthn';
  if (webauthn) index++;
  if (index !== tokens.length) return invalid;
  return { valid: true, section, detail, webauthn };
}

export function normalizeText(value: string): string {
  return value.slice(0, 512).replace(/([\p{Ll}\d])([\p{Lu}])/gu, '$1 $2')
    .normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
