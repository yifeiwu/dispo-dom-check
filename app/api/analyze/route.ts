import { NextResponse } from 'next/server';
import { analyze } from '@/lib/analyze';
import { normaliseInput, type NormalisedInput } from '@/lib/domain';
import { toAnalyzeResponse, toOutOfScopeResponse } from '@/lib/api-response';
import { NDJSON_MEDIA_TYPE, type AnalyzeStreamEvent } from '@/lib/api-types';
import { encodeLine } from '@/lib/ndjson';
import { getRateLimiter } from '@/lib/rate-limit';
import { isPolicyName, POLICIES, type PolicyName } from '@/lib/scoring/policies';

/**
 * The analysis endpoint.
 *
 * Node runtime because the collectors need SSRF-pinned sockets against arbitrary hosts and a generous
 * timeout. `maxDuration` sits well above `BUDGET.globalMs` so the orchestrator degrades gracefully
 * before the platform terminates the function.
 */
export const runtime = 'nodejs';
export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function clientKey(request: Request): string | null {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip')?.trim() || null;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  return handle(
    url.searchParams.get('domain') ?? '',
    url.searchParams.get('policy') ?? undefined,
    request,
  );
}

export async function POST(request: Request): Promise<Response> {
  let raw = '';
  let rawPolicy: string | undefined;
  try {
    const body = (await request.json()) as { domain?: unknown; policy?: unknown };
    raw = typeof body.domain === 'string' ? body.domain : '';
    rawPolicy = typeof body.policy === 'string' ? body.policy : undefined;
  } catch {
    raw = '';
  }
  return handle(raw, rawPolicy, request);
}

async function handle(
  raw: string,
  rawPolicy: string | undefined,
  request: Request,
): Promise<Response> {
  const key = clientKey(request);
  const limit = key ? await getRateLimiter().check(key) : null;

  if (limit?.limited) {
    return NextResponse.json(
      {
        error: 'rate_limited',
        message: 'Too many analyses from this client. The upstream sources are free, so please go easy.',
      },
      {
        status: 429,
        headers: { ...NO_STORE, 'retry-after': String(limit.retryAfterSeconds) },
      },
    );
  }

  let policy: PolicyName | undefined;
  if (rawPolicy !== undefined && rawPolicy.trim() !== '') {
    const normalisedPolicy = rawPolicy.trim().toLowerCase();
    if (!isPolicyName(normalisedPolicy)) {
      return NextResponse.json(
        {
          error: 'invalid_policy',
          message: `Unknown policy "${rawPolicy}". Valid policies: ${Object.keys(POLICIES).join(', ')}.`,
        },
        { status: 400, headers: NO_STORE },
      );
    }
    policy = normalisedPolicy;
  }

  const input = normaliseInput(raw);

  if (input.kind === 'rejected') {
    return NextResponse.json(
      { error: input.reason, message: input.explanation },
      { status: 400, headers: NO_STORE },
    );
  }

  if (input.kind === 'out_of_scope') {
    return NextResponse.json(toOutOfScopeResponse(input), { headers: NO_STORE });
  }

  if (wantsStream(request)) return streamed(input, policy);

  try {
    const result = await analyze(input, { policy });

    return NextResponse.json(toAnalyzeResponse(result), { headers: NO_STORE });
  } catch (error) {
    return NextResponse.json(
      { ...FAULT, detail: detailOf(error) },
      { status: 500, headers: NO_STORE },
    );
  }
}

function streamed(
  input: Extract<NormalisedInput, { kind: 'ok' }>,
  policy: PolicyName | undefined,
): Response {
  const encoder = new TextEncoder();

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: AnalyzeStreamEvent) => {
        try {
          controller.enqueue(encoder.encode(encodeLine(event)));
        } catch {
          // The client disconnected.
        }
      };

      try {
        const result = await analyze(input, {
          policy,
          onSource: (status) => send({ type: 'source', ...status }),
        });
        send({ type: 'result', ...toAnalyzeResponse(result) });
      } catch (error) {
        send({ type: 'error', ...FAULT, detail: detailOf(error) });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(body, {
    headers: {
      ...NO_STORE,
      'content-type': `${NDJSON_MEDIA_TYPE}; charset=utf-8`,
      'x-accel-buffering': 'no',
    },
  });
}

function wantsStream(request: Request): boolean {
  return request.headers.get('accept')?.includes(NDJSON_MEDIA_TYPE) ?? false;
}

const FAULT = {
  error: 'analysis_failed',
  message:
    'The analysis could not be completed. This is a fault in the service, not a finding about the domain.',
} as const;

function detailOf(error: unknown): string | undefined {
  return error instanceof Error ? error.message : undefined;
}
