import { NextRequest, NextResponse } from 'next/server';
import { trackBobWithSam3, VideoSegmentationRequest } from '@/lib/meta/samClient';
import { RequestBoundaryError, readBoundedJson, object, boundedNumber, admitLiveRequest, providerDeadline, privateLiveKey, hostedLiveKey, positiveInteger } from '@/lib/server/requestBoundary';

import { durableAdmission } from '@/lib/server/durableBudget';
import { hostedSetting } from '@/lib/server/cloudflareContext';

export const runtime = 'edge';
export const dynamic = 'force-dynamic';
const MAX_BODY = 8 * 1024 * 1024;
export async function POST(req: NextRequest) {
  try {
    const body = await readBoundedJson(req, MAX_BODY);
    if (!object(body) || !boundedNumber(body.width, 1, 4096) || !Number.isInteger(body.width) ||
        !boundedNumber(body.height, 1, 4096) || !Number.isInteger(body.height) || !boundedNumber(body.fps, 1, 120)) {
      throw new RequestBoundaryError(400, 'Valid width, height, fps and points are required.');
    }
    const width = body.width, height = body.height;
    const validPoint = (point: unknown) => object(point) && boundedNumber(point.x, 0, width-1) && boundedNumber(point.y, 0, height-1);
    if (!validPoint(body.pivot) || !validPoint(body.initialBobPoint)) throw new RequestBoundaryError(400, 'Valid pivot and initial point are required.');
    const box = body.initialBobBox;
    if (box !== undefined && (!object(box) || !boundedNumber(box.x,0,width-1) || !boundedNumber(box.y,0,height-1) ||
        !boundedNumber(box.width,1,width-box.x) || !boundedNumber(box.height,1,height-box.y))) {
      throw new RequestBoundaryError(400, 'Invalid bounding box.');
    }
    // Do not let an anonymous caller cause the provider to fetch arbitrary URLs.
    if (body.videoUrl !== undefined) throw new RequestBoundaryError(400, 'Use an inline video upload, not a URL.');
    const video = body.videoBase64;
    const mime = body.mimeType;
    const supported = ['video/mp4','video/quicktime','video/mov','video/webm'];
    if (mime !== undefined && (typeof mime !== 'string' || !supported.includes(mime))) {
      throw new RequestBoundaryError(400,'Unsupported video type.');
    }
    let inlineMime: string | undefined;
    if (video !== undefined) {
      if (typeof video !== 'string') throw new RequestBoundaryError(400, 'Invalid inline video.');
      const match = /^(?:data:(video\/(?:mp4|quicktime|mov|webm));base64,)?([A-Za-z0-9+/]+={0,2})$/.exec(video);
      if (!match || match[2].length % 4 !== 0 || (match[1] && mime && match[1] !== mime)) {
        throw new RequestBoundaryError(400, 'Invalid inline video.');
      }
      inlineMime = match[1];
    }
    const hostedKey = hostedLiveKey(req);
    const apiKey = hostedKey ?? privateLiveKey(req, 'segment');
    if (!apiKey) {
      return NextResponse.json({success:false, demoMode:true, message:'Demo Mode: live model requests are disabled. Use local tracking or the reference sample.'});
    }
    if (!video) throw new RequestBoundaryError(400,'An inline video is required.');
    if ((mime ?? inlineMime) === 'video/webm') throw new RequestBoundaryError(400,'Use an MP4 or MOV for private provider requests.');
    const rate = positiveInteger(hostedSetting('MODEL_REQUESTS_PER_MINUTE'),30);
    const quota = positiveInteger(hostedSetting('MODEL_REQUESTS_PER_SESSION'),100);
    const release = hostedKey
      ? rate && quota ? await durableAdmission(rate,quota) : undefined
      : admitLiveRequest();
    if (!release) throw new RequestBoundaryError(429,'Live model request budget unavailable or exhausted.');
    try {
      const input = {...body, mimeType: mime ?? inlineMime} as unknown as VideoSegmentationRequest;
      const result = await providerDeadline(signal => trackBobWithSam3(input, apiKey, signal), 20_000, req.signal);
      if (!result.success || !result.measurements.length) throw new Error('Invalid provider result');
      return NextResponse.json(result);
    } finally {
      await release();
    }
  } catch (error) {
    if (error instanceof RequestBoundaryError) return NextResponse.json({error:error.message}, {status:error.status});
    console.warn('Segmentation provider failed.');
    return NextResponse.json({error:'Live segmentation unavailable. Try local tracking.'}, {status:502});
  }
}
