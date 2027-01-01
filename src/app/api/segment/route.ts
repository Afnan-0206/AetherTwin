import { NextRequest, NextResponse } from 'next/server';
import { trackBobWithSam3, VideoSegmentationRequest } from '@/lib/meta/samClient';
import { RequestBoundaryError, readBoundedJson, object, boundedNumber, admitLiveRequest, providerDeadline } from '@/lib/server/requestBoundary';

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
    if (mime !== undefined && !['video/mp4','video/quicktime','video/mov','video/webm'].includes(String(mime))) throw new RequestBoundaryError(400,'Unsupported video type.');
    if (video !== undefined && (typeof video !== 'string' || !/^(?:data:video\/(?:mp4|quicktime|mov|webm);base64,)?[A-Za-z0-9+/]+={0,2}$/.test(video))) {
      throw new RequestBoundaryError(400, 'Invalid inline video.');
    }
    const apiKey = process.env.MODEL_API_KEY;
    if (!apiKey || process.env.MODEL_LIVE_REQUESTS_ENABLED !== 'true') {
      return NextResponse.json({success:false, demoMode:true, message:'Demo Mode: live model requests are disabled. Use local tracking or the reference sample.'});
    }
    if (!video) throw new RequestBoundaryError(400,'An inline video is required.');
    if (!admitLiveRequest()) throw new RequestBoundaryError(429,'Live model request budget unavailable or exhausted.');
    const result = await providerDeadline(signal => trackBobWithSam3(body as unknown as VideoSegmentationRequest, apiKey, signal));
    if (!result.success || !result.measurements.length) throw new Error('Invalid provider result');
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof RequestBoundaryError) return NextResponse.json({error:error.message}, {status:error.status});
    console.warn('Segmentation provider failed.');
    return NextResponse.json({error:'Live segmentation unavailable. Try local tracking.'}, {status:502});
  }
}
