// Hosted MCP accepts small tool arguments, never arbitrary bulk documents.
// Bound both JSON body bytes and nested tool-argument collection cardinality
// to prevent request-driven validation memory exhaustion (GHSA-46jr-4wx8-v453).
export const MAX_MCP_HTTP_BODY_BYTES = 256 * 1024;
export const MAX_MCP_TOOL_INPUT_ELEMENTS = 1_024;

function tooLargeResponse(): Response {
  return new Response(JSON.stringify({ error: 'MCP request body exceeds 256 KiB' }), {
    status: 413,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

// The Agents legacy-compatibility route does not forward maxRequestBodySize
// to its fallback transport. Enforce the same bound before either route parses
// JSON, including requests without a Content-Length header.
export async function boundHostedMcpRequestBody(
  request: Request,
): Promise<{ request: Request; rejection: Response | null }> {
  return boundPostRequestBody(request, MAX_MCP_HTTP_BODY_BYTES, (status) =>
    status === 413
      ? tooLargeResponse()
      : new Response(JSON.stringify({ error: 'Unable to read MCP request body' }), {
          status: 400,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
  );
}

// Reuse the bounded reader for small POST bodies that need endpoint-specific
// limits and error responses before invoking a buffering parser.
export async function boundPostRequestBody(
  request: Request,
  maxBytes: number,
  reject: (status: 400 | 413) => Response,
): Promise<{ request: Request; rejection: Response | null }> {
  if (request.method.toUpperCase() !== 'POST' || !request.body) {
    return { request, rejection: null };
  }

  // An upstream reader may already own or have consumed part of the stream.
  // Never validate only the remaining bytes or attempt to acquire its lock.
  if (request.bodyUsed || request.body.locked) {
    return { request, rejection: reject(400) };
  }

  const reportedLength = request.headers.get('content-length');
  if (reportedLength && /^\d+$/.test(reportedLength) && Number(reportedLength) > maxBytes) {
    void request.body.cancel('Request body limit exceeded').catch(() => {});
    return { request, rejection: reject(413) };
  }

  const reader = request.body.getReader();
  // Grow one bounded buffer rather than retaining a separate object for every
  // chunk. A fragmented request must not multiply the memory cost of its bytes.
  let buffer = new Uint8Array(0);
  let bytesRead = 0;
  try {
    while (true) {
      const chunk = await reader.read().catch(() => null);
      if (!chunk) {
        return { request, rejection: reject(400) };
      }
      const { done, value } = chunk;
      if (done) break;
      const nextLength = bytesRead + value.byteLength;
      if (nextLength > maxBytes) {
        // The size violation is definitive even if upstream cancellation fails
        // or never settles. Do not let cancellation delay the rejection.
        void reader.cancel('Request body limit exceeded').catch(() => {});
        return { request, rejection: reject(413) };
      }
      if (nextLength > buffer.byteLength) {
        const capacity = Math.min(
          maxBytes,
          Math.max(nextLength, buffer.byteLength * 2, 4096),
        );
        const grown = new Uint8Array(capacity);
        grown.set(buffer.subarray(0, bytesRead));
        buffer = grown;
      }
      buffer.set(value, bytesRead);
      bytesRead = nextLength;
    }
  } finally {
    reader.releaseLock();
  }

  return { request: new Request(request, { body: buffer.subarray(0, bytesRead) }), rejection: null };
}
