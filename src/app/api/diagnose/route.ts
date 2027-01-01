import { NextRequest, NextResponse } from 'next/server';
import { generateMuseSparkDiagnosis, MuseSparkDiagnosisInput } from '@/lib/meta/museSparkClient';
import { readBoundedJson, RequestBoundaryError, object, boundedNumber, providerDeadline, admitLiveRequest, privateLiveKey, hostedLiveKey, positiveInteger } from '@/lib/server/requestBoundary';

import { durableAdmission } from '@/lib/server/durableBudget';
import { hostedSetting } from '@/lib/server/cloudflareContext';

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
    const numericParameterKeys = ['dampingQuadratic','omega0SqUncertainty','dampingUncertainty','length'];
    const numericMetricKeys = ['trainMaeRad','trainMseRad','trainRmseRad','trainMaeDeg',
      'holdoutMaeRad','holdoutMseRad','holdoutRmseRad','holdoutMaeDeg',
      'baselineHoldoutMaeRad','baselineHoldoutRmseRad','baselineHoldoutMaeDeg'];
    if (numericParameterKeys.some(key => p[key] !== undefined && !boundedNumber(p[key],0,1e6)) ||
        numericMetricKeys.some(key => m[key] !== undefined && !boundedNumber(m[key],0,1e9)) ||
        (p.dragModel !== undefined && !['viscous_linear','aerodynamic_quadratic','combined'].includes(p.dragModel as string))) {
      throw new RequestBoundaryError(400,'Invalid optional diagnostic fields.');
    }
    if (!boundedNumber(body.trainCount,0,1e6) || !Number.isInteger(body.trainCount) ||
        !boundedNumber(body.holdoutCount,0,1e6) || !Number.isInteger(body.holdoutCount) ||
        !Array.isArray(body.warnings) || body.warnings.length > 50 || !body.warnings.every(w => typeof w==='string' && w.length<=500) ||
        typeof body.isSyntheticSample !== 'boolean' ||
        (body.calibratedLengthMeters !== null && !boundedNumber(body.calibratedLengthMeters,0.000001,1e6))) {
      throw new RequestBoundaryError(400,'Invalid diagnostic metadata.');
    }
    const input = body as unknown as MuseSparkDiagnosisInput;
    const hostedKey = hostedLiveKey(req);
    const key = hostedKey ?? privateLiveKey(req, 'diagnose');
    if (!key) {
      const local = await generateMuseSparkDiagnosis(input);
      return NextResponse.json(hostedSetting('MODEL_API_KEY')
        ? {...local, modelUsed:'local_deterministic_rules (live requests disabled)'}
        : local);
    }
    const rate = positiveInteger(hostedSetting('MODEL_REQUESTS_PER_MINUTE'),30);
    const quota = positiveInteger(hostedSetting('MODEL_REQUESTS_PER_SESSION'),100);
    const release = hostedKey
      ? rate && quota ? await durableAdmission(rate,quota) : undefined
      : admitLiveRequest();
    if (!release) throw new RequestBoundaryError(429,'Live model request budget unavailable or exhausted.');
    try {
      return NextResponse.json(await providerDeadline(signal => generateMuseSparkDiagnosis(input,key,signal), 20_000, req.signal));
    } catch {
      return NextResponse.json({...await generateMuseSparkDiagnosis(input), modelUsed:'local_fallback (provider unavailable)'});
    } finally {
      await release();
    }
  } catch (error) {
    if (error instanceof RequestBoundaryError) return NextResponse.json({error:error.message}, {status:error.status});
    console.warn('Diagnostic provider failed.');
    return NextResponse.json({error:'Unable to generate diagnostic.'}, {status:502});
  }
}
