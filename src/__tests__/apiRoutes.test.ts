import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { POST as segmentRoute } from '../app/api/segment/route';
import { POST as diagnoseRoute } from '../app/api/diagnose/route';
import { NextRequest } from 'next/server';

describe('Server API Routes (/api/segment & /api/diagnose)', () => {
  const originalEnv = process.env.MODEL_API_KEY;

  beforeEach(() => {
    delete process.env.MODEL_API_KEY;
  });

  afterEach(() => {
    process.env.MODEL_API_KEY = originalEnv;
  });

  it('/api/segment returns 400 for invalid/empty request payload', async () => {
    const req = new NextRequest('http://localhost:3000/api/segment', {
      method: 'POST',
      body: JSON.stringify({})
    });

    const res = await segmentRoute(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain('required');
  });

  it('/api/segment returns 200 with demoMode: true when MODEL_API_KEY is omitted', async () => {
    const req = new NextRequest('http://localhost:3000/api/segment', {
      method: 'POST',
      body: JSON.stringify({
        width: 640,
        height: 480,
        fps: 30,
        pivot: { x: 320, y: 80 },
        initialBobPoint: { x: 350, y: 300 }
      })
    });

    const res = await segmentRoute(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.demoMode).toBe(true);
    expect(data.success).toBe(false);
    expect(data.message).toContain('Demo Mode');
  });

  it('/api/diagnose returns 400 for empty or missing parameters/metrics', async () => {
    const req = new NextRequest('http://localhost:3000/api/diagnose', {
      method: 'POST',
      body: JSON.stringify({})
    });

    const res = await diagnoseRoute(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain('parameters and metrics are required');
  });

  it('/api/diagnose returns 400 for NaN or invalid numeric parameters', async () => {
    const req = new NextRequest('http://localhost:3000/api/diagnose', {
      method: 'POST',
      body: JSON.stringify({
        parameters: { omega0Sq: 'not-a-number', damping: null },
        metrics: { holdoutRmseDeg: 0.5 }
      })
    });

    const res = await diagnoseRoute(req);
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toContain('valid numeric');
  });

  it('/api/diagnose returns 200 with local fallback diagnostic when MODEL_API_KEY is omitted', async () => {
    const req = new NextRequest('http://localhost:3000/api/diagnose', {
      method: 'POST',
      body: JSON.stringify({
        parameters: {
          omega0Sq: 19.61,
          damping: 0.15,
          initialAngle: 0.55,
          initialVelocity: 0.0
        },
        metrics: {
          trainRmseDeg: 0.4,
          holdoutRmseDeg: 0.52,
          baselineHoldoutRmseDeg: 24.1,
          errorReductionPercent: 97.8
        },
        trainCount: 84,
        holdoutCount: 36,
        warnings: [],
        isSyntheticSample: true,
        calibratedLengthMeters: 0.5
      })
    });

    const res = await diagnoseRoute(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.isLiveModel).toBe(false);
    expect(data.modelUsed).toContain('No API Key');
    expect(data.diagnostic).toBeDefined();
    expect(data.diagnostic.summary).toContain('Verified Damped Pendulum Twin');
  });
});

describe('Generic public API boundary', () => {
  const point = {width:640,height:480,fps:30,pivot:{x:20,y:20},initialBobPoint:{x:30,y:30},videoBase64:'AAAA'};
  const make = (body:string, headers:Record<string,string>={}) => new NextRequest('http://localhost:3000/api/segment',{method:'POST',body,headers});
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  it('denies malformed JSON, remote URL, invalid geometry and oversized streams before provider calls', async () => {
    const mock=vi.fn();vi.stubGlobal('fetch',mock);
    expect((await segmentRoute(make('{'))).status).toBe(400);
    expect((await segmentRoute(make(JSON.stringify({...point,videoUrl:'https://example.invalid'})))).status).toBe(400);
    expect((await segmentRoute(make(JSON.stringify({...point,fps:'30'})))).status).toBe(400);
    expect((await segmentRoute(make('{}',{'content-length':String(10*1024*1024)}))).status).toBe(413);
    expect((await segmentRoute(make('x'.repeat(8*1024*1024+1)))).status).toBe(413);
    expect(mock).not.toHaveBeenCalled();
  });
  it('requires a live opt-in and explicit quota before any provider call',async()=>{
    const mock=vi.fn();vi.stubGlobal('fetch',mock);
    vi.stubEnv('MODEL_API_KEY','synthetic-key');
    vi.stubEnv('MODEL_LIVE_REQUESTS_ENABLED','false');
    expect((await (await segmentRoute(make(JSON.stringify(point)))).json()).demoMode).toBe(true);
    vi.stubEnv('MODEL_LIVE_REQUESTS_ENABLED','true');
    vi.stubEnv('MODEL_REQUESTS_PER_MINUTE','0');
    expect((await segmentRoute(make(JSON.stringify(point)))).status).toBe(429);
    expect(mock).not.toHaveBeenCalled();
  });
  it('returns a sanitized non-2xx provider error without raw private text',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('PRIVATE PROVIDER DATA',{status:503})));
    vi.stubEnv('MODEL_API_KEY','synthetic-key');
    vi.stubEnv('MODEL_LIVE_REQUESTS_ENABLED','true');
    vi.stubEnv('MODEL_REQUESTS_PER_MINUTE','30');
    const response=await segmentRoute(make(JSON.stringify(point)));
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('PRIVATE');
  });
  it('aborts timed out provider work and rejects with a bounded generic error',async()=>{
    const {providerDeadline}=await import('../lib/server/requestBoundary');
    let observed:AbortSignal | undefined;
    await expect(providerDeadline(signal=>{observed=signal;return new Promise(()=>{});},5)).rejects.toThrow('Provider timeout');
    expect(observed?.aborted).toBe(true);
  });
});
