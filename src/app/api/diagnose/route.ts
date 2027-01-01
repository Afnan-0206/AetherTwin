import { NextRequest, NextResponse } from 'next/server';
import { generateMuseSparkDiagnosis, MuseSparkDiagnosisInput } from '@/lib/meta/museSparkClient';
import { readBoundedJson, RequestBoundaryError, object, boundedNumber, providerDeadline, admitLiveRequest } from '@/lib/server/requestBoundary';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await readBoundedJson(req, 32 * 1024);
    if (!object(body) || !object(body.parameters) || !object(body.metrics)) throw new RequestBoundaryError(400, 'Invalid payload: parameters and metrics are required.');
    const p = body.parameters, m = body.metrics;
    if (!boundedNumber(p.omega0Sq,0.000001,1e6) || !boundedNumber(p.damping,0,1e6) ||
        !boundedNumber(p.initialAngle,-1e6,1e6) || !boundedNumber(p.initialVelocity,-1e6,1e6) ||
        (p.gravity !== undefined && !boundedNumber(p.gravity,0,1e6)) ||
        !boundedNumber(m.trainRmseDeg,0,1e9) || !boundedNumber(m.holdoutRmseDeg,0,1e9) ||
        !boundedNumber(m.baselineHoldoutRmseDeg,0,1e9) || !boundedNumber(m.errorReductionPercent,-1e9,100)) {
      throw new RequestBoundaryError(400,'Parameters and metrics must contain valid numeric values.');
    }
    if (!boundedNumber(body.trainCount,0,1e6) || !Number.isInteger(body.trainCount) ||
        !boundedNumber(body.holdoutCount,0,1e6) || !Number.isInteger(body.holdoutCount) ||
        !Array.isArray(body.warnings) || body.warnings.length > 50 || !body.warnings.every(w => typeof w==='string' && w.length<=500) ||
        typeof body.isSyntheticSample !== 'boolean' ||
        (body.calibratedLengthMeters !== null && !boundedNumber(body.calibratedLengthMeters,0.000001,1e6))) {
      throw new RequestBoundaryError(400,'Invalid diagnostic metadata.');
    }
    const input = body as unknown as MuseSparkDiagnosisInput;
    const key = process.env.MODEL_API_KEY;
    if (!key || process.env.MODEL_LIVE_REQUESTS_ENABLED !== 'true') return NextResponse.json(await generateMuseSparkDiagnosis(input));
    if (!admitLiveRequest()) throw new RequestBoundaryError(429,'Live model request budget unavailable or exhausted.');
    try {
      return NextResponse.json(await providerDeadline(signal => generateMuseSparkDiagnosis(input,key,signal)));
    } catch {
      return NextResponse.json({...await generateMuseSparkDiagnosis(input), modelUsed:'local_fallback (provider unavailable)'});
    }
  } catch (error) {
    if (error instanceof RequestBoundaryError) return NextResponse.json({error:error.message}, {status:error.status});
    console.warn('Diagnostic provider failed.');
    return NextResponse.json({error:'Unable to generate diagnostic.'}, {status:502});
  }
}
