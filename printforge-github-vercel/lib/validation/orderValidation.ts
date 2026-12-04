/**
 * Shared server-side and client-contract validation helpers for PrintForge forms,
 * Broadcast requests, Creator showcase publications, Shipping addresses, and Checkout.
 */

export const REQUIRED_FIELD_ERROR = 'Compila prima questo campo';
export const SHIPPING_REQUIRED_ERROR = "Compila prima l'indirizzo di spedizione";

export interface ShippingAddressInput {
  name?: unknown;
  street?: unknown;
  city?: unknown;
  cap?: unknown;
  prov?: unknown;
  phone?: unknown;
  country?: unknown;
  notes?: unknown;
}

export interface NormalizedShippingAddress {
  name: string;
  street: string;
  city: string;
  cap: string;
  prov: string;
  phone: string;
  country: string;
  notes: string;
  full: string;
}

export interface PaymentValidationInput {
  method?: unknown;
  cardValidated?: unknown;
  cardLast4?: unknown;
  cardHolder?: unknown;
}

export interface NormalizedPaymentValidation {
  method: string;
  cardValidated: boolean;
  cardLast4: string;
  cardHolder: string;
}

export interface FieldValidationResult<T> {
  valid: boolean;
  errors: Record<string, string>;
  firstErrorMessage?: string;
  value?: T;
}

export function cleanText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).replace(/\s+/g, ' ').trim();
}

export function parsePositiveMoney(value: unknown): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? value : 0;
  }
  if (typeof value !== 'string') return 0;
  let cleaned = value.replace(/[^0-9.,-]/g, '').trim();
  if (!cleaned) return 0;
  if (cleaned.includes(',') && cleaned.includes('.')) {
    if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (cleaned.includes(',')) {
    cleaned = cleaned.replace(',', '.');
  }
  const num = parseFloat(cleaned);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

export function isValidPostalCode(cap: string): boolean {
  const clean = cleanText(cap);
  if (!clean) return false;
  if (/^\d+$/.test(clean)) {
    return clean.length === 5;
  }
  return /^[A-Za-z0-9\s-]{4,10}$/.test(clean);
}

export function isValidPhone(phone: string): boolean {
  const clean = cleanText(phone);
  if (!clean) return false;
  const digits = clean.replace(/\D/g, '');
  return digits.length >= 6 && /^[+]?[\d\s().-]{6,24}$/.test(clean);
}

export function parsePositiveDimensions(dimensions: string): boolean {
  const clean = cleanText(dimensions);
  if (!clean) return false;
  const nums = clean.match(/\d+(?:[.,]\d+)?/g);
  if (!nums || nums.length === 0) {
    return clean.length >= 3;
  }
  return nums.some((n) => parseFloat(n.replace(',', '.')) > 0);
}

export function computeVolumeCm3FromInput(rawVol: unknown, dimensions?: string): number {
  const numeric = typeof rawVol === 'number'
    ? rawVol
    : parseFloat(String(rawVol ?? '').replace(',', '.'));
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.round(numeric * 100) / 100;
  }
  const cleanDims = cleanText(dimensions);
  const parts = cleanDims.match(/\d+(?:[.,]\d+)?/g);
  if (parts && parts.length >= 3) {
    const x = parseFloat(parts[0].replace(',', '.')) || 0;
    const y = parseFloat(parts[1].replace(',', '.')) || 0;
    const z = parseFloat(parts[2].replace(',', '.')) || 0;
    if (x > 0 && y > 0 && z > 0) {
      return Math.round(((x * y * z) / 1000) * 100) / 100;
    }
  }
  return 0;
}

export function validateShippingAddress(
  input: ShippingAddressInput | null | undefined,
  fieldMap?: Partial<Record<'name' | 'street' | 'city' | 'cap' | 'prov' | 'phone', string>>
): FieldValidationResult<NormalizedShippingAddress> {
  const raw = input || {};
  const keys = {
    name: fieldMap?.name || 'shippingName',
    street: fieldMap?.street || 'shippingStreet',
    city: fieldMap?.city || 'shippingCity',
    cap: fieldMap?.cap || 'shippingCap',
    prov: fieldMap?.prov || 'shippingProv',
    phone: fieldMap?.phone || 'shippingPhone',
  };

  const name = cleanText(raw.name);
  const street = cleanText(raw.street);
  const city = cleanText(raw.city);
  const cap = cleanText(raw.cap);
  const prov = cleanText(raw.prov).toUpperCase();
  const phone = cleanText(raw.phone);
  const country = cleanText(raw.country || 'IT').toUpperCase() || 'IT';
  const notes = cleanText(raw.notes);

  const errors: Record<string, string> = {};

  if (name.length < 2) {
    errors[keys.name] = REQUIRED_FIELD_ERROR;
  }
  if (street.length < 4) {
    errors[keys.street] = REQUIRED_FIELD_ERROR;
  }
  if (city.length < 2) {
    errors[keys.city] = REQUIRED_FIELD_ERROR;
  }
  if (!isValidPostalCode(cap)) {
    errors[keys.cap] = cap ? 'CAP non valido (es. 20121)' : REQUIRED_FIELD_ERROR;
  }
  if (prov.length < 2 || prov.length > 10) {
    errors[keys.prov] = REQUIRED_FIELD_ERROR;
  }
  if (!isValidPhone(phone)) {
    errors[keys.phone] = phone ? 'Numero di telefono non valido' : REQUIRED_FIELD_ERROR;
  }

  const valid = Object.keys(errors).length === 0;
  const full = valid ? `${name} — ${street}, ${cap} ${city} (${prov}) · Tel. ${phone}` : '';

  return {
    valid,
    errors,
    firstErrorMessage: valid ? undefined : SHIPPING_REQUIRED_ERROR,
    value: { name, street, city, cap, prov, phone, country, notes, full },
  };
}

export function validateCheckoutPaymentPayload(
  paymentMethod: unknown,
  paymentValidation?: PaymentValidationInput | null
): FieldValidationResult<NormalizedPaymentValidation> {
  const method = cleanText(paymentMethod).toLowerCase() || 'card';
  const allowed = new Set([
    'card',
    'stripe_card',
    'stripe_checkout',
    'apple_pay',
    'google_pay',
    'klarna',
    'sepa',
    'sepa_debit',
  ]);

  const errors: Record<string, string> = {};
  if (!allowed.has(method)) {
    errors.paymentMethod = 'Seleziona un metodo di pagamento valido.';
    return {
      valid: false,
      errors,
      firstErrorMessage: errors.paymentMethod,
    };
  }

  const pv = paymentValidation || {};
  const cardValidated = Boolean(pv.cardValidated);
  const cardLast4 = cleanText(pv.cardLast4).replace(/\D/g, '').slice(-4);
  const cardHolder = cleanText(pv.cardHolder);

  if (method === 'card' || method === 'stripe_card') {
    if (!cardValidated) {
      errors.reviewCardNumber = 'Compila prima i dati completi della carta (numero, scadenza, CVC, intestatario).';
    }
    if (!/^\d{4}$/.test(cardLast4)) {
      errors.reviewCardNumber = errors.reviewCardNumber || REQUIRED_FIELD_ERROR;
    }
    if (cardHolder.length < 2) {
      errors.reviewCardHolder = REQUIRED_FIELD_ERROR;
    }
  }

  const valid = Object.keys(errors).length === 0;
  return {
    valid,
    errors,
    firstErrorMessage: valid ? undefined : Object.values(errors)[0],
    value: { method, cardValidated, cardLast4, cardHolder },
  };
}

export function validateClientBroadcastRequestPayload(
  input: Record<string, unknown>
): FieldValidationResult<{
  id: string;
  title: string;
  usage: string;
  material: string;
  color: string;
  tolerance: string;
  infill: string;
  quantity: string;
  dimensions: string;
  volumeCm3: number;
  budgetEur: number;
  fileName: string;
  fileUrl: string | null;
  shipping: NormalizedShippingAddress;
  legalAccepted: boolean;
}> {
  const id = cleanText(input.id);
  const title = cleanText(input.title);
  const usage = cleanText(input.usage);
  const material = cleanText(input.material);
  const color = cleanText(input.color);
  const tolerance = cleanText(input.tolerance || 'Standard ±0.2 mm');
  const infill = cleanText(input.infill);
  const quantityRaw = cleanText(input.quantity);
  const dimensions = cleanText(input.dimensions);
  const fileName = cleanText(input.fileName);
  const rawFileUrl = cleanText(input.fileUrl ?? input.file_url ?? input.workPhotoUrl);
  const fileUrl = rawFileUrl && !rawFileUrl.startsWith('data:') ? rawFileUrl : null;
  const volumeCm3 = computeVolumeCm3FromInput(input.volumeCm3 ?? input.volume_cm3, dimensions);
  const budgetEur = parsePositiveMoney(input.budgetEur ?? input.budget);
  const legalAccepted = Boolean(input.legalAccepted);
  const isDirectShowcase = Boolean(input.isDirectShowcase || input.isShowcaseOrder);

  const errors: Record<string, string> = {};

  if (!id || id.toUpperCase().startsWith('USER-PROFILE-')) {
    errors.id = 'Identificativo richiesta non valido (USER-PROFILE non consentito).';
  }
  if (title.length < 2) {
    errors.reqTitle = REQUIRED_FIELD_ERROR;
  }
  if (!isDirectShowcase && usage.length < 2) {
    errors.reqUsage = REQUIRED_FIELD_ERROR;
  }
  if (material.length < 2) {
    errors.reqMaterial = REQUIRED_FIELD_ERROR;
  }
  if (!parsePositiveDimensions(dimensions) && !fileName) {
    errors.dimX = REQUIRED_FIELD_ERROR;
  }
  if (color.length < 2) {
    errors.reqColor = REQUIRED_FIELD_ERROR;
  }
  if (infill.length < 2) {
    errors.reqInfill = REQUIRED_FIELD_ERROR;
  }
  const qtyMatch = quantityRaw.match(/\d+/);
  const qtyNum = qtyMatch ? parseInt(qtyMatch[0], 10) : 0;
  if (!quantityRaw || qtyNum < 1) {
    errors.reqQuantity = REQUIRED_FIELD_ERROR;
  }
  if (!Number.isFinite(budgetEur) || budgetEur <= 0) {
    errors.reqBudget = REQUIRED_FIELD_ERROR;
  }
  if (!isDirectShowcase && !legalAccepted) {
    errors.checkLegalCompliance = REQUIRED_FIELD_ERROR;
  }

  const shippingRes = validateShippingAddress(
    {
      name: input.shippingName ?? input.clientName,
      street: input.shippingStreet,
      city: input.shippingCity ?? input.clientCity,
      cap: input.shippingCap,
      prov: input.shippingProv,
      phone: input.shippingPhone,
      country: input.shippingCountry,
      notes: input.shippingNotes,
    },
    {
      name: 'reqShippingName',
      street: 'reqShippingStreet',
      city: 'reqShippingCity',
      cap: 'reqShippingCap',
      prov: 'reqShippingProv',
      phone: 'reqShippingPhone',
    }
  );

  Object.assign(errors, shippingRes.errors);

  const valid = Object.keys(errors).length === 0;
  return {
    valid,
    errors,
    firstErrorMessage: valid
      ? undefined
      : Object.values(errors)[0] || REQUIRED_FIELD_ERROR,
    value: {
      id,
      title,
      usage: usage || 'Opera Vetrina PrintForge',
      material,
      color,
      tolerance,
      infill,
      quantity: quantityRaw,
      dimensions,
      volumeCm3,
      budgetEur,
      fileName: fileName || 'part.stl',
      fileUrl,
      shipping: shippingRes.value!,
      legalAccepted: legalAccepted || isDirectShowcase,
    },
  };
}

export function validateCreatorPortfolioWorkPayload(
  input: Record<string, unknown>
): FieldValidationResult<{
  id: string;
  title: string;
  description: string;
  category: string;
  material: string;
  color: string;
  dimensions: string;
  quantity: string;
  infill: string;
  baseMakerPrice: number;
  photoUrl: string;
}> {
  const id = cleanText(input.id);
  const title = cleanText(input.title);
  const description = cleanText(input.description);
  const category = cleanText(input.category);
  const material = cleanText(input.material);
  const color = cleanText(input.color);
  const dimensions = cleanText(input.dimensions);
  const quantity = cleanText(input.quantity);
  const infill = cleanText(input.infill);
  const baseMakerPrice = parsePositiveMoney(input.baseMakerPrice ?? input.price);
  const photoUrl = typeof input.photoUrl === 'string' ? input.photoUrl.trim() : '';

  const errors: Record<string, string> = {};

  if (!id) errors.id = REQUIRED_FIELD_ERROR;
  if (!photoUrl) errors.portfolioPhotoInput = REQUIRED_FIELD_ERROR;
  if (title.length < 2) errors.portfolioTitle = REQUIRED_FIELD_ERROR;
  if (description.length < 2) errors.portfolioDesc = REQUIRED_FIELD_ERROR;
  if (category.length < 2) errors.portfolioCategory = REQUIRED_FIELD_ERROR;
  if (material.length < 2) errors.portfolioMaterial = REQUIRED_FIELD_ERROR;
  if (color.length < 2) errors.portfolioColor = REQUIRED_FIELD_ERROR;
  if (dimensions.length < 2) errors.portfolioDimensions = REQUIRED_FIELD_ERROR;
  if (quantity.length < 1) errors.portfolioQuantity = REQUIRED_FIELD_ERROR;
  if (infill.length < 2) errors.portfolioInfill = REQUIRED_FIELD_ERROR;
  if (!Number.isFinite(baseMakerPrice) || baseMakerPrice <= 0) {
    errors.portfolioPrice = REQUIRED_FIELD_ERROR;
  }

  const valid = Object.keys(errors).length === 0;
  return {
    valid,
    errors,
    firstErrorMessage: valid ? undefined : REQUIRED_FIELD_ERROR,
    value: {
      id,
      title,
      description,
      category,
      material,
      color,
      dimensions,
      quantity,
      infill,
      baseMakerPrice,
      photoUrl,
    },
  };
}
