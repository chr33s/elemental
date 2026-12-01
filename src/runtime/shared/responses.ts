import {
	containsDeferred,
	renderToReadableStream,
	renderToString,
	type HtmlRenderable,
	type RenderDeferredOptions,
} from "./html.ts";
import { ROUTER_HEADER_NAME } from "./router-protocol.ts";

export function htmlResponse(
	body: HtmlRenderable,
	status = 200,
	options: RenderDeferredOptions = {},
): Response {
	const headers: Record<string, string> = {
		"content-type": "text/html; charset=utf-8",
		"referrer-policy": "strict-origin-when-cross-origin",
		vary: ROUTER_HEADER_NAME,
		"x-content-type-options": "nosniff",
	};

	// Only documents with deferred() content stream; everything else stays a
	// single string body. Plain strings go through the same escaped-by-default
	// pipeline as every other renderable; raw markup must be wrapped in
	// safeHtml()/html``.
	if (containsDeferred(body)) {
		// Ask reverse proxies such as nginx not to buffer the progressive body.
		headers["x-accel-buffering"] = "no";

		return new Response(renderToReadableStream(body, options), { headers, status });
	}

	return new Response(renderToString(body), { headers, status });
}
export function textResponse(
	body: string,
	status: number,
	extraHeaders?: Record<string, string>,
): Response {
	return new Response(body, {
		headers: {
			"content-type": "text/plain; charset=utf-8",
			...extraHeaders,
		},
		status,
	});
}
