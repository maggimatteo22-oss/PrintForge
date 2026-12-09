import { NextRequest, NextResponse } from 'next/server';

/**
 * POST /api/shipping/packlink/simulate-status
 * Permanently retired in favor of real Packlink PRO API (`PACKLINK_API_KEY`)
 * and real webhook delivery verification (`/api/webhooks/packlink`).
 */
export async function POST(_req: NextRequest) {
  return NextResponse.json(
    {
      success: false,
      code: 'SIMULATOR_REMOVED',
      error:
        'Endpoint di simulazione rimosso: il sistema utilizza esclusivamente API reali Packlink PRO (PACKLINK_API_KEY) e il webhook /api/webhooks/packlink.',
    },
    { status: 410 }
  );
}
