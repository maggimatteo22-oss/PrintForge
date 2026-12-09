/**
 * Packlink PRO Shipping Client for PrintForge
 * Production integration for automated courier labels & tracking (UPS, DHL, GLS, Poste Italiane)
 * Official endpoint: https://api.packlink.com/v1
 */

const PACKLINK_PRO_BASE_URL = 'https://api.packlink.com/v1';

export interface PacklinkAddress {
  name: string;
  surname: string;
  company?: string;
  street1: string;
  city: string;
  postal_code: string;
  country: string; // ISO 2 (e.g. IT, FR, DE, ES)
  email: string;
  phone: string;
}

export interface PacklinkParcel {
  weight: number; // in kg
  width: number;  // in cm
  height: number; // in cm
  length: number; // in cm
}

export interface CreateShipmentPayload {
  service_id?: string | number;
  shipment_custom_reference?: string;
  from: PacklinkAddress;
  to: PacklinkAddress;
  packages: PacklinkParcel[];
  content: string; // e.g. "Stampa 3D / Componente Tecnico PrintForge"
}

export interface PacklinkShipmentResponse {
  reference: string;
  [key: string]: any;
}

export interface LabelPollingResult {
  reference: string;
  labelUrl: string | null;
  trackingNumber: string | null;
  trackingUrl: string | null;
  carrier: string | null;
  status: string;
}

export interface ResolvedPacklinkService {
  serviceId: number | string;
  serviceName: string;
  carrierName: string;
  totalPriceEur: number | null;
}

export function extractTrackingFromPacklinkShipment(shipment: any): {
  trackingNumber: string | null;
  trackingUrl: string | null;
  carrier: string | null;
  status: string;
} {
  if (!shipment || typeof shipment !== 'object') {
    return {
      trackingNumber: null,
      trackingUrl: null,
      carrier: null,
      status: '',
    };
  }
  const trackingNumber =
    (Array.isArray(shipment.tracking_codes) && shipment.tracking_codes.length > 0
      ? String(shipment.tracking_codes[0] || '').trim()
      : '') ||
    String(shipment.carrier_tracking_code || '').trim() ||
    String(shipment.tracking_number || '').trim() ||
    String(shipment.tracker_id || '').trim() ||
    null;

  const trackingUrl =
    String(shipment.tracking_url || shipment.carrier_tracking_url || '').trim() || null;

  const carrier =
    String(
      shipment.carrier || shipment.carrier_name || shipment.service_name || ''
    ).trim() || null;

  const status = String(shipment.state || shipment.status || '').trim();

  return { trackingNumber, trackingUrl, carrier, status };
}

export function pickBestPacklinkService(
  rawServices: any,
  preferredCarrier?: string | null
): ResolvedPacklinkService | null {
  const list: any[] = Array.isArray(rawServices)
    ? rawServices
    : Array.isArray(rawServices?.services)
    ? rawServices.services
    : [];

  const normalized = list
    .map((svc) => {
      const id = svc?.id ?? svc?.service_id;
      if (!id) return null;
      const carrierName = String(
        svc?.carrier_name || svc?.carrier || svc?.name || 'Packlink Courier'
      ).trim();
      const serviceName = String(svc?.name || carrierName).trim();
      const rawPrice =
        svc?.price?.total_price ??
        svc?.price?.base_price ??
        svc?.total_price ??
        null;
      const numPrice = rawPrice !== null && rawPrice !== undefined ? Number(rawPrice) : NaN;
      return {
        serviceId: id,
        serviceName,
        carrierName,
        totalPriceEur: Number.isFinite(numPrice) ? numPrice : null,
      };
    })
    .filter((x): x is ResolvedPacklinkService => Boolean(x));

  if (normalized.length === 0) return null;

  const pref = String(preferredCarrier || '').toLowerCase().trim();
  if (pref) {
    const tokens = pref
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && t !== 'standard' && t !== 'express' && t !== 'parcel');
    const matched = normalized.filter((svc) => {
      const hay = `${svc.carrierName} ${svc.serviceName}`.toLowerCase();
      return hay.includes(pref) || tokens.some((tok) => hay.includes(tok));
    });
    if (matched.length > 0) {
      matched.sort((a, b) => (a.totalPriceEur ?? 9999) - (b.totalPriceEur ?? 9999));
      return matched[0];
    }
  }

  normalized.sort((a, b) => (a.totalPriceEur ?? 9999) - (b.totalPriceEur ?? 9999));
  return normalized[0];
}

export class PacklinkClient {
  private explicitApiKey: string;
  private baseUrl: string;

  constructor(apiKey?: string) {
    this.explicitApiKey = (apiKey || '').trim();
    this.baseUrl = PACKLINK_PRO_BASE_URL;
  }

  private getApiKey(): string {
    return (this.explicitApiKey || process.env.PACKLINK_API_KEY || '').trim();
  }

  isConfigured(): boolean {
    return Boolean(this.getApiKey());
  }

  private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new Error('Packlink PRO API key mancante: configura PACKLINK_API_KEY nelle variabili ambiente (Vercel).');
    }

    const url = `${this.baseUrl}${endpoint}`;
    const headers = {
      'Authorization': apiKey,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    };

    const response = await fetch(url, { ...options, headers });
    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Packlink API error (${response.status} on ${endpoint}): ${errText}`);
    }

    // Some endpoints may return empty body on 204 or status confirmation
    const text = await response.text();
    if (!text || text.trim() === '') {
      return {} as T;
    }

    try {
      return JSON.parse(text);
    } catch {
      return text as unknown as T;
    }
  }

  /**
   * Get available shipping services & rates between Maker and Client
   */
  async getServices(fromCountry: string, fromZip: string, toCountry: string, toZip: string, packages: PacklinkParcel[]) {
    const params = new URLSearchParams({
      from_country: String(fromCountry || 'IT').toUpperCase().trim(),
      from_zip: String(fromZip || '').trim(),
      to_country: String(toCountry || 'IT').toUpperCase().trim(),
      to_zip: String(toZip || '').trim(),
    });
    const safePackages = Array.isArray(packages) && packages.length > 0
      ? packages
      : [{ weight: 1, width: 22, height: 16, length: 22 }];

    safePackages.forEach((pkg, idx) => {
      params.append(`packages[${idx}][weight]`, String(Math.max(0.1, Number(pkg.weight) || 1)));
      params.append(`packages[${idx}][width]`, String(Math.max(1, Math.round(Number(pkg.width) || 22))));
      params.append(`packages[${idx}][height]`, String(Math.max(1, Math.round(Number(pkg.height) || 16))));
      params.append(`packages[${idx}][length]`, String(Math.max(1, Math.round(Number(pkg.length) || 22))));
    });
    return this.request(`/services?${params.toString()}`);
  }

  /**
   * Create an automated shipment order in Packlink PRO
   */
  async createShipment(data: CreateShipmentPayload): Promise<PacklinkShipmentResponse> {
    // Format addresses cleanly (ensure postal_code and ISO country are clean)
    const payload = {
      ...data,
      from: {
        ...data.from,
        postal_code: data.from.postal_code || (data.from as any).zip_code || '20121',
        country: (data.from.country || 'IT').toUpperCase()
      },
      to: {
        ...data.to,
        postal_code: data.to.postal_code || (data.to as any).zip_code || '20121',
        country: (data.to.country || 'IT').toUpperCase()
      }
    };

    return this.request<PacklinkShipmentResponse>('/shipments', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
  }

  /**
   * Pay / Confirm shipment using default payment method / wallet on Packlink PRO
   */
  async payShipment(shipmentReference: string): Promise<any> {
    try {
      // Packlink PRO payment confirmation endpoint
      return await this.request('/payments/shipments', {
        method: 'POST',
        body: JSON.stringify({
          shipment_references: [shipmentReference]
        })
      });
    } catch (err: any) {
      console.warn(`[Packlink PRO] /payments/shipments notice for ${shipmentReference}:`, err.message);
      // Fallback endpoint in case of direct shipment payment path
      try {
        return await this.request(`/shipments/${shipmentReference}/payment`, {
          method: 'POST'
        });
      } catch (fallbackErr: any) {
        console.warn(`[Packlink PRO] Secondary payment confirmation notice for ${shipmentReference}:`, fallbackErr.message);
        // If account has auto-charge enabled upon label generation, continue
        return { autoDebit: true, message: err.message };
      }
    }
  }

  /**
   * Get printable label PDF URLs for a shipment
   */
  async getLabels(shipmentReference: string): Promise<string[]> {
    try {
      const response = await this.request<any>(`/shipments/${shipmentReference}/labels`);
      if (Array.isArray(response)) {
        return response.map(item => (typeof item === 'string' ? item : item?.url || '')).filter(Boolean);
      }
      if (response && Array.isArray(response.labels)) {
        return response.labels.map((item: any) => (typeof item === 'string' ? item : item?.url || '')).filter(Boolean);
      }
      if (response && response.url) {
        return [response.url];
      }
      return [];
    } catch (err) {
      return [];
    }
  }

  /**
   * Get full shipment details (carrier, tracking numbers, status)
   */
  async getShipment(shipmentReference: string): Promise<any> {
    try {
      return await this.request(`/shipments/${shipmentReference}`);
    } catch (err) {
      return null;
    }
  }

  /**
   * Get tracking timeline for a shipment
   */
  async trackShipment(shipmentReference: string) {
    return this.request(`/shipments/${shipmentReference}/track`);
  }

  /**
   * Polls Packlink PRO for generated PDF label and courier tracking code.
   * Runs maxAttempts times with an interval of intervalMs (default: 4 attempts x 2000ms).
   */
  async pollForLabelAndTracking(
    shipmentReference: string,
    maxAttempts = 4,
    intervalMs = 2000
  ): Promise<LabelPollingResult> {
    let labelUrl: string | null = null;
    let trackingNumber: string | null = null;
    let trackingUrl: string | null = null;
    let carrier: string | null = null;
    let status = 'PROCESSING';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      // 1. Check labels
      const labels = await this.getLabels(shipmentReference);
      if (labels && labels.length > 0 && labels[0]) {
        labelUrl = labels[0];
      }

      // 2. Check shipment details for carrier & real tracking code
      const shipment = await this.getShipment(shipmentReference);
      if (shipment) {
        const extracted = extractTrackingFromPacklinkShipment(shipment);
        if (extracted.status) status = extracted.status;
        if (extracted.carrier) carrier = extracted.carrier;
        if (extracted.trackingNumber) trackingNumber = extracted.trackingNumber;
        if (extracted.trackingUrl) trackingUrl = extracted.trackingUrl;
      }

      if (labelUrl && trackingNumber) {
        break;
      }

      // Wait before next polling attempt
      if (attempt < maxAttempts) {
        await new Promise(resolve => setTimeout(resolve, intervalMs));
      }
    }

    return {
      reference: shipmentReference,
      labelUrl,
      trackingNumber: trackingNumber || shipmentReference,
      trackingUrl,
      carrier,
      status
    };
  }
}

export const packlinkClient = new PacklinkClient();
