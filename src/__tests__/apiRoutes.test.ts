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
    if (originalEnv === undefined) delete process.env.MODEL_API_KEY;
    else process.env.MODEL_API_KEY = originalEnv;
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
  const diagnostic = {
    parameters: {omega0Sq:19.61,damping:0.15,initialAngle:0.55,initialVelocity:0},
    metrics: {trainRmseDeg:0.4,holdoutRmseDeg:0.52,baselineHoldoutRmseDeg:24.1,errorReductionPercent:97.8},
    trainCount:84,holdoutCount:36,warnings:[],isSyntheticSample:true,calibratedLengthMeters:0.5
  };
  const token = 'private-test-token-with-32-characters';
  const make = (body:string, headers:Record<string,string>={}, route='segment', host='localhost') =>
    new NextRequest(`http://${host}:3000/api/${route}`,{method:'POST',body,headers});
  const authorized = (value: unknown, route='segment') =>
    make(JSON.stringify(value), {authorization:`Bearer ${token}`}, route);
  function enable(route='segment') {
    vi.stubEnv('NODE_ENV','development');
    vi.stubEnv('MODEL_API_KEY','synthetic-provider-key');
    vi.stubEnv('MODEL_LIVE_REQUESTS_ENABLED','true');
    vi.stubEnv('MODEL_LIVE_SCOPE','private-single-isolate');
    vi.stubEnv('MODEL_LIVE_ROUTE',route);
    vi.stubEnv('MODEL_OPERATOR_ACCESS_TOKEN',token);
    vi.stubEnv('MODEL_REQUESTS_PER_MINUTE','30');
    vi.stubEnv('MODEL_REQUESTS_PER_SESSION','100');
  }
  afterEach(() => { vi.useRealTimers();vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  it('denies malformed JSON, remote URL, wrong types and oversized streams before provider calls', async () => {
    const mock=vi.fn();vi.stubGlobal('fetch',mock);enable();
    for (const invalid of ['{',JSON.stringify({...point,videoUrl:'https://example.invalid'}),JSON.stringify({...point,fps:'30'}),
      JSON.stringify({...point,mimeType:['video/mp4']}),JSON.stringify({...point,videoBase64:'A'}),
      JSON.stringify({...point,videoBase64:'data:video/mp4;base64,AAAA',mimeType:'video/webm'})]) {
      expect((await segmentRoute(make(invalid,{authorization:`Bearer ${token}`}))).status).toBe(400);
    }
    expect((await segmentRoute(make('{}',{'content-length':String(10*1024*1024)}))).status).toBe(413);
    expect((await segmentRoute(make('x'.repeat(8*1024*1024+1)))).status).toBe(413);
    enable('diagnose');
    expect((await diagnoseRoute(make('{',{},'diagnose'))).status).toBe(400);
    expect((await diagnoseRoute(authorized({...diagnostic,warnings:['x'.repeat(501)]},'diagnose'))).status).toBe(400);
    expect((await diagnoseRoute(authorized({...diagnostic,trainCount:'84'},'diagnose'))).status).toBe(400);
    expect((await diagnoseRoute(make('x'.repeat(32*1024+1),{},'diagnose'))).status).toBe(413);
    expect(mock).not.toHaveBeenCalled();
  });
  it('never enables live calls in production, even with all live flags and a token', async()=>{
    const mock=vi.fn();vi.stubGlobal('fetch',mock);enable();
    vi.stubEnv('NODE_ENV','production');
    expect((await (await segmentRoute(authorized(point))).json()).demoMode).toBe(true);
    vi.stubEnv('MODEL_LIVE_ROUTE','diagnose');
    expect((await (await diagnoseRoute(authorized(diagnostic,'diagnose'))).json()).isLiveModel).toBe(false);
    expect(mock).not.toHaveBeenCalled();
  });
  it('requires an explicit private isolate, chosen route, loopback and operator token',async()=>{
    const mock=vi.fn();vi.stubGlobal('fetch',mock);enable();
    vi.stubEnv('MODEL_LIVE_SCOPE','');
    expect((await (await segmentRoute(authorized(point))).json()).demoMode).toBe(true);
    vi.stubEnv('MODEL_LIVE_SCOPE','private-single-isolate');
    expect((await (await segmentRoute(make(JSON.stringify(point)))).json()).demoMode).toBe(true);
    expect((await (await segmentRoute(make(JSON.stringify(point),{authorization:`Bearer ${token}`},'segment','remote.invalid'))).json()).demoMode).toBe(true);
    expect((await (await diagnoseRoute(authorized(diagnostic,'diagnose'))).json()).isLiveModel).toBe(false);
    vi.stubEnv('MODEL_REQUESTS_PER_MINUTE','0');
    expect((await segmentRoute(authorized(point))).status).toBe(429);
    vi.stubEnv('MODEL_REQUESTS_PER_MINUTE','5');
    vi.stubEnv('MODEL_REQUESTS_PER_SESSION','');
    expect((await segmentRoute(authorized(point))).status).toBe(429);
    expect(mock).not.toHaveBeenCalled();
  });
  it('limits rolling rate, concurrent calls, lifetime and clock rollback with no refund',async()=>{
    const {createLiveBudget}=await import('../lib/server/requestBoundary');
    const budget=createLiveBudget();
    const first=budget.admit(59_999,1,2);
    expect(first).toBeTypeOf('function');
    expect(budget.admit(60_000,1,2)).toBeUndefined();
    first!();
    expect(budget.admit(60_000,1,2)).toBeUndefined();
    const second=budget.admit(119_999,1,2);
    expect(second).toBeTypeOf('function');
    first!(); // idempotent: must not release the second admission
    expect(budget.admit(120_000,30,3)).toBeUndefined();
    second!();
    expect(budget.admit(120_001,30,2)).toBeUndefined();
    expect(budget.admit(1,30,100)).toBeUndefined();
  });
  it('returns sanitized non-2xx and malformed provider results without private text',async()=>{
    const mock=vi.fn();vi.stubGlobal('fetch',mock);enable();
    mock.mockResolvedValueOnce(new Response('PRIVATE PROVIDER DATA',{status:503}));
    const response=await segmentRoute(authorized(point));
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain('PRIVATE');
    mock.mockResolvedValueOnce(new Response('data: {bad PRIVATE JSON}\n'));
    const malformed=await segmentRoute(authorized(point));
    expect(malformed.status).toBe(502);
    expect(await malformed.text()).not.toContain('PRIVATE');
    mock.mockResolvedValueOnce(new Response('x'.repeat(8*1024*1024+1)));
    expect((await segmentRoute(authorized(point))).status).toBe(502);
    expect(mock).toHaveBeenCalledTimes(3);
  });
  it('validates diagnostic provider shape, bounds upstream bodies and labels fallback',async()=>{
    const mock=vi.fn();vi.stubGlobal('fetch',mock);enable('diagnose');
    const good = {summary:'Synthetic provider fixture',dampingRegime:'underdamped',qualityAssessment:'high_fidelity',
      observedPhenomena:['Observed fixture'],physicalExplanations:['Explanation fixture'],limitations:['Fixture only']};
    mock.mockResolvedValueOnce(new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(good)}}]})));
    expect((await (await diagnoseRoute(authorized(diagnostic,'diagnose'))).json()).isLiveModel).toBe(true);
    for (const response of [new Response('PRIVATE',{status:503}),
      new Response(JSON.stringify({choices:[{message:{content:'PRIVATE'}}]})),
      new Response('x'.repeat(128*1024+1))]) {
      mock.mockResolvedValueOnce(response);
      const body=await (await diagnoseRoute(authorized(diagnostic,'diagnose'))).json();
      expect(body.isLiveModel).toBe(false);
      expect(body.modelUsed).toContain('local_fallback');
      expect(JSON.stringify(body)).not.toContain('PRIVATE');
    }
    expect(mock).toHaveBeenCalledTimes(4);
  });
  it('aborts stalled request body and timed out provider work',async()=>{
    const {providerDeadline,readBoundedJson}=await import('../lib/server/requestBoundary');
    let observed:AbortSignal | undefined;
    await expect(providerDeadline(signal=>{observed=signal;return new Promise(()=>{});},5)).rejects.toThrow('Provider timeout');
    expect(observed?.aborted).toBe(true);
    let cancelled=false;
    const body=new ReadableStream<Uint8Array>({cancel(){cancelled=true;}});
    const request={body,headers:new Headers(),signal:new AbortController().signal} as Request;
    await expect(readBoundedJson(request,10,5)).rejects.toMatchObject({status:408});
    expect(cancelled).toBe(true);
  });
  it('aborts an actual route provider timeout and never exposes thrown details',async()=>{
    vi.useFakeTimers();
    enable();
    let observed: AbortSignal | undefined;
    const mock=vi.fn((_url, init: RequestInit)=>{
      observed=init.signal as AbortSignal;
      return new Promise<Response>(()=>{});
    });
    vi.stubGlobal('fetch',mock);
    const promise=segmentRoute(authorized(point));
    await vi.waitFor(()=>expect(mock).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(20_001);
    const response=await promise;
    expect(response.status).toBe(502);
    expect(observed?.aborted).toBe(true);
    expect(await response.text()).not.toContain('synthetic-provider-key');
  });
});
