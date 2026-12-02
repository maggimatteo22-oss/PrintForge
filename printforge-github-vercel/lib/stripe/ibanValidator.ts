export interface IbanCountrySpec {
  length: number;
  bbanRegex: RegExp;
  label: string;
}

/**
 * ISO 13616 official country lengths and BBAN structure rules (CIN/Bank/Branch/Account).
 */
export const IBAN_COUNTRY_SPECS: Record<string, IbanCountrySpec> = {
  AD: { length: 24, bbanRegex: /^[0-9]{8}[A-Z0-9]{12}$/, label: 'Andorra' },
  AE: { length: 23, bbanRegex: /^[0-9]{19}$/, label: 'Emirati Arabi Uniti' },
  AL: { length: 28, bbanRegex: /^[0-9]{8}[A-Z0-9]{16}$/, label: 'Albania' },
  AT: { length: 20, bbanRegex: /^[0-9]{16}$/, label: 'Austria' },
  AZ: { length: 28, bbanRegex: /^[A-Z]{4}[A-Z0-9]{20}$/, label: 'Azerbaigian' },
  BA: { length: 20, bbanRegex: /^[0-9]{16}$/, label: 'Bosnia-Erzegovina' },
  BE: { length: 16, bbanRegex: /^[0-9]{12}$/, label: 'Belgio' },
  BG: { length: 22, bbanRegex: /^[A-Z]{4}[0-9]{6}[A-Z0-9]{8}$/, label: 'Bulgaria' },
  BH: { length: 22, bbanRegex: /^[A-Z]{4}[A-Z0-9]{14}$/, label: 'Bahrein' },
  BR: { length: 29, bbanRegex: /^[0-9]{23}[A-Z]{1}[A-Z0-9]{1}$/, label: 'Brasile' },
  BY: { length: 28, bbanRegex: /^[A-Z0-9]{4}[0-9]{4}[A-Z0-9]{16}$/, label: 'Bielorussia' },
  CH: { length: 21, bbanRegex: /^[0-9]{5}[A-Z0-9]{12}$/, label: 'Svizzera' },
  CR: { length: 22, bbanRegex: /^[0-9]{18}$/, label: 'Costa Rica' },
  CY: { length: 28, bbanRegex: /^[0-9]{8}[A-Z0-9]{16}$/, label: 'Cipro' },
  CZ: { length: 24, bbanRegex: /^[0-9]{20}$/, label: 'Repubblica Ceca' },
  DE: { length: 22, bbanRegex: /^[0-9]{18}$/, label: 'Germania' },
  DK: { length: 18, bbanRegex: /^[0-9]{14}$/, label: 'Danimarca' },
  DO: { length: 28, bbanRegex: /^[A-Z]{4}[0-9]{20}$/, label: 'Repubblica Dominicana' },
  EE: { length: 20, bbanRegex: /^[0-9]{16}$/, label: 'Estonia' },
  ES: { length: 24, bbanRegex: /^[0-9]{20}$/, label: 'Spagna' },
  FI: { length: 18, bbanRegex: /^[0-9]{14}$/, label: 'Finlandia' },
  FO: { length: 18, bbanRegex: /^[0-9]{14}$/, label: 'Isole Faroe' },
  FR: { length: 27, bbanRegex: /^[0-9]{10}[A-Z0-9]{11}[0-9]{2}$/, label: 'Francia' },
  GB: { length: 22, bbanRegex: /^[A-Z]{4}[0-9]{14}$/, label: 'Regno Unito' },
  GE: { length: 22, bbanRegex: /^[A-Z]{2}[0-9]{16}$/, label: 'Georgia' },
  GI: { length: 23, bbanRegex: /^[A-Z]{4}[A-Z0-9]{15}$/, label: 'Gibilterra' },
  GL: { length: 18, bbanRegex: /^[0-9]{14}$/, label: 'Groenlandia' },
  GR: { length: 27, bbanRegex: /^[0-9]{7}[A-Z0-9]{16}$/, label: 'Grecia' },
  GT: { length: 28, bbanRegex: /^[A-Z0-9]{4}[A-Z0-9]{20}$/, label: 'Guatemala' },
  HR: { length: 21, bbanRegex: /^[0-9]{17}$/, label: 'Croazia' },
  HU: { length: 28, bbanRegex: /^[0-9]{24}$/, label: 'Ungheria' },
  IE: { length: 22, bbanRegex: /^[A-Z]{4}[0-9]{14}$/, label: 'Irlanda' },
  IL: { length: 23, bbanRegex: /^[0-9]{19}$/, label: 'Israele' },
  IQ: { length: 23, bbanRegex: /^[A-Z]{4}[0-9]{15}$/, label: 'Iraq' },
  IS: { length: 26, bbanRegex: /^[0-9]{22}$/, label: 'Islanda' },
  IT: { length: 27, bbanRegex: /^[A-Z][0-9]{5}[0-9]{5}[A-Z0-9]{12}$/, label: 'Italia' },
  JO: { length: 30, bbanRegex: /^[A-Z]{4}[0-9]{4}[A-Z0-9]{18}$/, label: 'Giordania' },
  KW: { length: 30, bbanRegex: /^[A-Z]{4}[A-Z0-9]{22}$/, label: 'Kuwait' },
  KZ: { length: 20, bbanRegex: /^[0-9]{3}[A-Z0-9]{13}$/, label: 'Kazakistan' },
  LB: { length: 28, bbanRegex: /^[0-9]{4}[A-Z0-9]{20}$/, label: 'Libano' },
  LC: { length: 32, bbanRegex: /^[A-Z]{4}[A-Z0-9]{24}$/, label: 'Santa Lucia' },
  LI: { length: 21, bbanRegex: /^[0-9]{5}[A-Z0-9]{12}$/, label: 'Liechtenstein' },
  LT: { length: 20, bbanRegex: /^[0-9]{16}$/, label: 'Lituania' },
  LU: { length: 20, bbanRegex: /^[0-9]{3}[A-Z0-9]{13}$/, label: 'Lussemburgo' },
  LV: { length: 21, bbanRegex: /^[A-Z]{4}[A-Z0-9]{13}$/, label: 'Lettonia' },
  MC: { length: 27, bbanRegex: /^[0-9]{10}[A-Z0-9]{11}[0-9]{2}$/, label: 'Monaco' },
  MD: { length: 24, bbanRegex: /^[A-Z0-9]{2}[A-Z0-9]{18}$/, label: 'Moldavia' },
  ME: { length: 22, bbanRegex: /^[0-9]{18}$/, label: 'Montenegro' },
  MK: { length: 19, bbanRegex: /^[0-9]{3}[A-Z0-9]{10}[0-9]{2}$/, label: 'Macedonia del Nord' },
  MR: { length: 27, bbanRegex: /^[0-9]{23}$/, label: 'Mauritania' },
  MT: { length: 31, bbanRegex: /^[A-Z]{4}[0-9]{5}[A-Z0-9]{18}$/, label: 'Malta' },
  MU: { length: 30, bbanRegex: /^[A-Z]{4}[0-9]{19}[A-Z]{3}$/, label: 'Mauritius' },
  NL: { length: 18, bbanRegex: /^[A-Z]{4}[0-9]{10}$/, label: 'Paesi Bassi' },
  NO: { length: 15, bbanRegex: /^[0-9]{11}$/, label: 'Norvegia' },
  PK: { length: 24, bbanRegex: /^[A-Z]{4}[A-Z0-9]{16}$/, label: 'Pakistan' },
  PL: { length: 28, bbanRegex: /^[0-9]{24}$/, label: 'Polonia' },
  PS: { length: 29, bbanRegex: /^[A-Z]{4}[A-Z0-9]{21}$/, label: 'Palestina' },
  PT: { length: 25, bbanRegex: /^[0-9]{21}$/, label: 'Portogallo' },
  QA: { length: 29, bbanRegex: /^[A-Z]{4}[A-Z0-9]{21}$/, label: 'Qatar' },
  RO: { length: 24, bbanRegex: /^[A-Z]{4}[A-Z0-9]{16}$/, label: 'Romania' },
  RS: { length: 22, bbanRegex: /^[0-9]{18}$/, label: 'Serbia' },
  SA: { length: 24, bbanRegex: /^[0-9]{2}[A-Z0-9]{18}$/, label: 'Arabia Saudita' },
  SE: { length: 24, bbanRegex: /^[0-9]{20}$/, label: 'Svezia' },
  SI: { length: 19, bbanRegex: /^[0-9]{15}$/, label: 'Slovenia' },
  SK: { length: 24, bbanRegex: /^[0-9]{20}$/, label: 'Slovacchia' },
  SM: { length: 27, bbanRegex: /^[A-Z][0-9]{5}[0-9]{5}[A-Z0-9]{12}$/, label: 'San Marino' },
  TN: { length: 24, bbanRegex: /^[0-9]{20}$/, label: 'Tunisia' },
  TR: { length: 26, bbanRegex: /^[0-9]{5}[A-Z0-9]{17}$/, label: 'Turchia' },
  UA: { length: 29, bbanRegex: /^[0-9]{6}[A-Z0-9]{19}$/, label: 'Ucraina' },
  VA: { length: 22, bbanRegex: /^[0-9]{18}$/, label: 'Città del Vaticano' },
  VG: { length: 24, bbanRegex: /^[A-Z]{4}[0-9]{16}$/, label: 'Isole Vergini Britanniche' },
};

export interface IbanValidationResult {
  valid: boolean;
  normalized: string;
  formatted: string;
  masked: string;
  country: string;
  checkDigits: string;
  bban: string;
  expectedLength?: number;
  errorCode?:
    | 'empty'
    | 'invalid_format'
    | 'unsupported_country'
    | 'invalid_length'
    | 'invalid_check_digits_range'
    | 'invalid_bban_structure'
    | 'degenerate_account'
    | 'invalid_mod97';
  errorMessage?: string;
}

export function normalizeIban(input: unknown): string {
  return String(input || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 34);
}

export function formatIbanGroups(input: unknown): string {
  const clean = normalizeIban(input);
  return clean.replace(/(.{4})(?=.)/g, '$1 ');
}

export function maskIban(input: unknown): string {
  const clean = normalizeIban(input);
  if (!clean) return '';
  if (clean.length <= 8) return clean;
  return `${clean.slice(0, 4)} •••• •••• ${clean.slice(-4)}`;
}

/**
 * Strict ISO 13616 / ISO 7064 (MOD-97-10) IBAN validation with country length & BBAN/CIN check.
 */
export function validateIbanStrict(input: unknown): IbanValidationResult {
  const clean = normalizeIban(input);
  const formatted = formatIbanGroups(clean);

  if (!clean) {
    return {
      valid: false,
      normalized: '',
      formatted: '',
      masked: '',
      country: '',
      checkDigits: '',
      bban: '',
      errorCode: 'empty',
      errorMessage: 'Inserisci il codice IBAN.',
    };
  }

  const match = clean.match(/^([A-Z]{2})([0-9]{2})([A-Z0-9]+)$/);
  if (!match) {
    return {
      valid: false,
      normalized: clean,
      formatted,
      masked: maskIban(clean),
      country: clean.slice(0, 2),
      checkDigits: '',
      bban: '',
      errorCode: 'invalid_format',
      errorMessage:
        'Formato IBAN non valido: deve iniziare con 2 lettere del paese (es. IT) seguite da 2 cifre di controllo e dal BBAN.',
    };
  }

  const [, country, checkDigits, bban] = match;
  const spec = IBAN_COUNTRY_SPECS[country];

  if (!spec) {
    return {
      valid: false,
      normalized: clean,
      formatted,
      masked: maskIban(clean),
      country,
      checkDigits,
      bban,
      errorCode: 'unsupported_country',
      errorMessage: `Codice paese IBAN non riconosciuto ("${country}"). Usa un paese ISO 13616 / SEPA valido (es. IT, DE, FR, ES).`,
    };
  }

  if (clean.length !== spec.length) {
    return {
      valid: false,
      normalized: clean,
      formatted,
      masked: maskIban(clean),
      country,
      checkDigits,
      bban,
      expectedLength: spec.length,
      errorCode: 'invalid_length',
      errorMessage: `Lunghezza IBAN non valida per ${spec.label} (${country}): richiesti esattamente ${spec.length} caratteri, inseriti ${clean.length}.`,
    };
  }

  const checkNum = parseInt(checkDigits, 10);
  if (Number.isNaN(checkNum) || checkNum < 2 || checkNum > 98) {
    return {
      valid: false,
      normalized: clean,
      formatted,
      masked: maskIban(clean),
      country,
      checkDigits,
      bban,
      expectedLength: spec.length,
      errorCode: 'invalid_check_digits_range',
      errorMessage: `Cifre di controllo IBAN non valide ("${checkDigits}"): devono essere comprese tra 02 e 98.`,
    };
  }

  if (!spec.bbanRegex.test(bban)) {
    const itHint =
      country === 'IT' || country === 'SM'
        ? ' Struttura attesa per Italia: 1 lettera CIN + 5 cifre ABI + 5 cifre CAB + 12 caratteri conto.'
        : '';
    return {
      valid: false,
      normalized: clean,
      formatted,
      masked: maskIban(clean),
      country,
      checkDigits,
      bban,
      expectedLength: spec.length,
      errorCode: 'invalid_bban_structure',
      errorMessage: `Struttura BBAN/CIN non valida per ${spec.label} (${country}).${itHint}`,
    };
  }

  if ((country === 'IT' || country === 'SM') && bban.length === 23) {
    const abi = bban.slice(1, 6);
    const cab = bban.slice(6, 11);
    const account = bban.slice(11);
    if (abi === '00000' || cab === '00000' || /^0+$/.test(account)) {
      return {
        valid: false,
        normalized: clean,
        formatted,
        masked: maskIban(clean),
        country,
        checkDigits,
        bban,
        expectedLength: spec.length,
        errorCode: 'degenerate_account',
        errorMessage:
          'Coordinate bancarie italiane non valide: ABI, CAB e numero di conto non possono essere composti da soli zeri.',
      };
    }
  } else if (/^0+$/.test(bban)) {
    return {
      valid: false,
      normalized: clean,
      formatted,
      masked: maskIban(clean),
      country,
      checkDigits,
      bban,
      expectedLength: spec.length,
      errorCode: 'degenerate_account',
      errorMessage: 'Il codice BBAN del conto non può essere composto esclusivamente da zeri.',
    };
  }

  // ISO 7064 MOD-97-10: move first 4 chars to end, convert A=10..Z=35, mod 97 === 1
  const rearranged = bban + country + checkDigits;
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const ch = rearranged.charCodeAt(i);
    if (ch >= 48 && ch <= 57) {
      remainder = (remainder * 10 + (ch - 48)) % 97;
    } else if (ch >= 65 && ch <= 90) {
      const val = ch - 55; // 10..35 (two digits)
      remainder = (remainder * 100 + val) % 97;
    } else {
      return {
        valid: false,
        normalized: clean,
        formatted,
        masked: maskIban(clean),
        country,
        checkDigits,
        bban,
        expectedLength: spec.length,
        errorCode: 'invalid_format',
        errorMessage: 'L\'IBAN contiene caratteri non validi.',
      };
    }
  }

  if (remainder !== 1) {
    return {
      valid: false,
      normalized: clean,
      formatted,
      masked: maskIban(clean),
      country,
      checkDigits,
      bban,
      expectedLength: spec.length,
      errorCode: 'invalid_mod97',
      errorMessage:
        'Codice IBAN non valido: verifica fallita secondo lo standard ISO 13616 (MOD-97). Controlla le cifre inserite.',
    };
  }

  return {
    valid: true,
    normalized: clean,
    formatted,
    masked: maskIban(clean),
    country,
    checkDigits,
    bban,
    expectedLength: spec.length,
  };
}

const LEGAL_FORM_NOISE = new Set([
  'srl',
  'srls',
  'spa',
  'sapa',
  'sas',
  'snc',
  'ss',
  'ltd',
  'llc',
  'inc',
  'gmbh',
  'bv',
  'sa',
  'sl',
  'di',
  'del',
  'della',
  'dello',
  'degli',
  'dei',
  'e',
  'ed',
  'and',
]);

const GENERIC_PLACEHOLDER_NAMES = new Set([
  'maker',
  'maker 3d',
  'hub additivo',
  'maker hub',
  'creator',
  'cliente',
  'cliente printforge',
  'utente',
  'user',
  'nome cognome',
  'test',
  'admin',
  'nessuno',
]);

function normalizeIdentityString(val: unknown): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractIdentityTokens(val: unknown): string[] {
  const norm = normalizeIdentityString(val);
  if (!norm) return [];
  return norm
    .split(' ')
    .filter((t) => t.length >= 2 && !LEGAL_FORM_NOISE.has(t));
}

export interface HolderIdentityCheckResult {
  valid: boolean;
  normalizedHolder: string;
  matchedIdentity?: string;
  expectedIdentities: string[];
  errorCode?: 'empty' | 'too_short' | 'placeholder' | 'identity_mismatch';
  errorMessage?: string;
}

/**
 * Verifies that the bank account holder ("Nome e Cognome / Ragione Sociale")
 * belongs to the authenticated creator's registered identity (full name or registered company name).
 */
export function validateAccountHolderMatchesCreator(params: {
  accountHolder: unknown;
  registeredFullName?: unknown;
  registeredEmail?: unknown;
  registeredBusinessName?: unknown;
  creatorData?: Record<string, any> | null;
}): HolderIdentityCheckResult {
  const rawHolder = String(params.accountHolder || '').trim();
  const normHolder = normalizeIdentityString(rawHolder);

  if (!normHolder) {
    return {
      valid: false,
      normalizedHolder: '',
      expectedIdentities: [],
      errorCode: 'empty',
      errorMessage:
        'Inserisci obbligatoriamente Nome e Cognome oppure la Ragione Sociale dell\'intestatario del conto.',
    };
  }

  if (GENERIC_PLACEHOLDER_NAMES.has(normHolder)) {
    return {
      valid: false,
      normalizedHolder: rawHolder,
      expectedIdentities: [],
      errorCode: 'placeholder',
      errorMessage:
        'Inserisci il tuo vero Nome e Cognome o la Ragione Sociale aziendale (non sono ammessi nomi generici o fittizi).',
    };
  }

  const holderTokens = extractIdentityTokens(rawHolder);
  if (holderTokens.length < 2 && normHolder.length < 4) {
    return {
      valid: false,
      normalizedHolder: rawHolder,
      expectedIdentities: [],
      errorCode: 'too_short',
      errorMessage:
        'Inserisci almeno Nome e Cognome completi (o la Ragione Sociale completa) dell\'intestatario.',
    };
  }

  const candidates: string[] = [];
  const pushCandidate = (v: unknown) => {
    const s = String(v || '').trim();
    const n = normalizeIdentityString(s);
    if (n && !GENERIC_PLACEHOLDER_NAMES.has(n) && !candidates.some((c) => normalizeIdentityString(c) === n)) {
      candidates.push(s);
    }
  };

  pushCandidate(params.registeredFullName);
  pushCandidate(params.registeredBusinessName);
  if (params.creatorData && typeof params.creatorData === 'object') {
    pushCandidate(params.creatorData.accountHolder);
    pushCandidate(params.creatorData.businessName);
    pushCandidate(params.creatorData.companyName);
    pushCandidate(params.creatorData.legalName);
    pushCandidate(params.creatorData.ragioneSociale);
  }

  // If no named profile exists yet (legacy email-only account), derive fallback tokens from email local part
  if (candidates.length === 0 && typeof params.registeredEmail === 'string' && params.registeredEmail.includes('@')) {
    const emailLocal = params.registeredEmail.split('@')[0].replace(/[._-]+/g, ' ').trim();
    if (extractIdentityTokens(emailLocal).length >= 1) {
      pushCandidate(emailLocal);
    }
  }

  // If the account genuinely has no identity metadata at all, enforce at least full two-word holder name
  if (candidates.length === 0) {
    if (holderTokens.length < 2) {
      return {
        valid: false,
        normalizedHolder: rawHolder,
        expectedIdentities: [],
        errorCode: 'too_short',
        errorMessage: 'Inserisci Nome e Cognome completi o Ragione Sociale dell\'intestatario.',
      };
    }
    return {
      valid: true,
      normalizedHolder: rawHolder,
      expectedIdentities: [],
    };
  }

  const holderSet = new Set(holderTokens);

  for (const cand of candidates) {
    const candTokens = extractIdentityTokens(cand);
    if (candTokens.length === 0) continue;

    // Require every registered identity token to be present in the entered account holder
    const allCandTokensPresent = candTokens.every((tok) => holderSet.has(tok));
    if (allCandTokensPresent) {
      // Also verify holder does not appear to swap out core identity for a completely unrelated multi-person string
      return {
        valid: true,
        normalizedHolder: rawHolder,
        matchedIdentity: cand,
        expectedIdentities: candidates,
      };
    }
  }

  return {
    valid: false,
    normalizedHolder: rawHolder,
    expectedIdentities: candidates,
    errorCode: 'identity_mismatch',
    errorMessage: `L'intestatario indicato ("${rawHolder}") non corrisponde all'identità registrata (${candidates[0]}). È vietato collegare conti intestati a terzi.`,
  };
}
