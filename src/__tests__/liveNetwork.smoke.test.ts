import { describe, it, expect, vi, afterEach } from 'vitest';
import { generateMuseSparkDiagnosis, MuseSparkDiagnosisInput } from '../lib/meta/museSparkClient';
import { trackBobWithSam3, VideoSegmentationRequest } from '../lib/meta/samClient';
import { POST as segmentRoute } from '../app/api/segment/route';
import { NextRequest } from 'next/server';

describe('OFFLINE PROVIDER CONTRACT SMOKE TESTS (mock responses)', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
  const sampleInput: MuseSparkDiagnosisInput = {
    parameters: {
      omega0Sq: 19.61,
      damping: 0.15,
      initialAngle: 0.55,
      initialVelocity: 0.0,
      length: 0.5,
      gravity: 9.81
    },
    metrics: {
      trainMaeRad: 0.005,
      trainMseRad: 0.00003,
      trainRmseRad: 0.0055,
      trainMaeDeg: 0.28,
      trainRmseDeg: 0.31,
      holdoutMaeRad: 0.008,
      holdoutMseRad: 0.00008,
      holdoutRmseRad: 0.0089,
      holdoutMaeDeg: 0.45,
      holdoutRmseDeg: 0.51,
      baselineHoldoutMaeRad: 0.35,
      baselineHoldoutRmseRad: 0.4,
      baselineHoldoutMaeDeg: 20.0,
      baselineHoldoutRmseDeg: 22.9,
      errorReductionPercent: 97.8
    },
    trainCount: 84,
    holdoutCount: 36,
    warnings: [],
    isSyntheticSample: true,
    calibratedLengthMeters: 0.5
  };

  const sampleVideoReq: VideoSegmentationRequest = {
    width: 640,
    height: 480,
    fps: 30,
    initialBobPoint: { x: 350, y: 300 },
    initialBobBox: { x: 330, y: 280, width: 40, height: 40 },
    pivot: { x: 320, y: 80 },
    videoBase64: 'data:video/mp4;base64,AAAAHGZ0eXBtcDQyAAAAAG1wNDJpc29tYXZjMQ=='
  };

  // --- 1. MISSING CREDENTIALS TESTS ---
  it('1. Muse Spark with missing credentials returns deterministic fallback without calling API', async () => {
    const result = await generateMuseSparkDiagnosis(sampleInput, undefined);

    expect(result.isLiveModel).toBe(false);
    expect(result.modelUsed).toContain('No API Key');
    expect(result.diagnostic.summary).toContain('Verified Damped Pendulum Twin');
    expect(result.diagnostic.dampingRegime).toBe('underdamped');
  });

  it('2. Route /api/segment with missing credentials transparently enters Demo Mode (no faked API output)', async () => {
    vi.stubEnv('MODEL_API_KEY','');
    const req = new NextRequest('http://localhost:3000/api/segment', {
      method: 'POST',
      body: JSON.stringify(sampleVideoReq)
    });

    const res = await segmentRoute(req);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.demoMode).toBe(true);
    expect(data.success).toBe(false);
    expect(data.message).toContain('Demo Mode');
  });

  it('mocked 401 chat response is labeled fallback, not live output', async () => {
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('PRIVATE UPSTREAM',{status:401})));
    const result=await generateMuseSparkDiagnosis(sampleInput,'synthetic-test-key');
    expect(result.isLiveModel).toBe(false);
    expect(result.modelUsed).toContain('API error: 401');
    expect(JSON.stringify(result)).not.toContain('PRIVATE UPSTREAM');
  });

  it('mocked segmentation 401 rejects with a generic error',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(new Response('PRIVATE UPSTREAM',{status:401})));
    await expect(trackBobWithSam3(sampleVideoReq,'synthetic-test-key')).rejects.toThrow('Segmentation provider returned an error.');
  });
});
