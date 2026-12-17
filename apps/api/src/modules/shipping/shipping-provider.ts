import { randomUUID } from 'node:crypto';

export interface ShipmentResult {
  readonly trackingRef: string;
  readonly carrier: string;
  readonly status: 'PENDING' | 'IN_TRANSIT';
}

/**
 * ShippingProvider (spec 07). P0 ships with a deterministic mock; a real carrier adapter
 * implements the same three methods and nothing above it changes.
 */
export interface ShippingProvider {
  readonly name: string;
  createShipment(input: { orderId: string; reference: string }): Promise<ShipmentResult>;
  trackShipment(trackingRef: string): Promise<{ trackingRef: string; status: 'PENDING' | 'IN_TRANSIT' | 'DELIVERED' }>;
  cancelShipment(trackingRef: string): Promise<void>;
}

export class MockShippingProvider implements ShippingProvider {
  readonly name: string;

  constructor(private readonly carrier = 'mock-carrier') {
    this.name = carrier;
  }

  async createShipment(input: { orderId: string; reference: string }): Promise<ShipmentResult> {
    return {
      trackingRef: `MOCK-${input.reference}-${randomUUID().slice(0, 8).toUpperCase()}`,
      carrier: this.carrier,
      status: 'IN_TRANSIT',
    };
  }

  async trackShipment(trackingRef: string) {
    return { trackingRef, status: 'IN_TRANSIT' as const };
  }

  async cancelShipment(): Promise<void> {
    return undefined;
  }
}
