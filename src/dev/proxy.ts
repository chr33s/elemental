import { type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { createDevClientInjectionStream } from "./classify.ts";
import type { DevSseMessage } from "./types.ts";

const DEV_EVENTS_PATH = "/__elemental/dev/events";

export async function handleProxyRequest(
	request: IncomingMessage,
	response: ServerResponse,
	options: {
		childPort: number;
		devClientHref: string;
		sseClients: Set<ServerResponse>;
	},
): Promise<void> {
	const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");

	if (requestUrl.pathname === DEV_EVENTS_PATH) {
		response.writeHead(200, {
			"cache-control": "no-cache, no-transform",
			connection: "keep-alive",
			"content-type": "text/event-stream",
		});
		response.write("retry: 500\n\n");
		options.sseClients.add(response);
		request.once("close", () => {
			options.sseClients.delete(response);
			response.end();
		});
		return;
	}

	const proxiedResponse = await proxyToChild(request, options.childPort);

	response.statusCode = proxiedResponse.status;

	for (const [headerName, headerValue] of proxiedResponse.headers) {
		const lowerCaseHeaderName = headerName.toLowerCase();

		// Fetch Headers iteration yields each set-cookie entry separately, and
		// setHeader replaces prior values, so cookies are copied as one array.
		if (lowerCaseHeaderName === "content-length" || lowerCaseHeaderName === "set-cookie") {
			continue;
		}

		response.setHeader(headerName, headerValue);
	}

	const setCookieHeaders = proxiedResponse.headers.getSetCookie();

	if (setCookieHeaders.length > 0) {
		response.setHeader("set-cookie", setCookieHeaders);
	}

	if ((request.method ?? "GET") === "HEAD" || proxiedResponse.body === null) {
		response.end();
		return;
	}

	if (proxiedResponse.headers.get("content-type")?.includes("text/html") === true) {
		// Forward chunks as they arrive so out-of-order streamed documents
		// keep flushing progressively in dev.
		const reader = proxiedResponse.body
			.pipeThrough(createDevClientInjectionStream(options.devClientHref))
			.getReader();

		try {
			for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
				response.write(chunk.value);
			}
		} finally {
			reader.releaseLock();
			response.end();
		}

		return;
	}

	response.end(Buffer.from(await proxiedResponse.arrayBuffer()));
}

export function broadcastDevMessage(clients: Set<ServerResponse>, message: DevSseMessage): void {
	const payload = `data: ${JSON.stringify(message)}\n\n`;

	for (const client of clients) {
		client.write(payload);
	}
}

const HOP_BY_HOP_HEADERS = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailer",
	"transfer-encoding",
	"upgrade",
]);

async function proxyToChild(request: IncomingMessage, childPort: number): Promise<Response> {
	const url = new URL(request.url ?? "/", `http://127.0.0.1:${childPort}`);
	const headers = new Headers();

	for (const [headerName, headerValue] of Object.entries(request.headers)) {
		if (headerValue === undefined || HOP_BY_HOP_HEADERS.has(headerName.toLowerCase())) {
			continue;
		}

		headers.set(headerName, Array.isArray(headerValue) ? headerValue.join(", ") : headerValue);
	}

	const method = request.method ?? "GET";

	return fetch(url, {
		body:
			method === "GET" || method === "HEAD"
				? undefined
				: (Readable.toWeb(request) as ReadableStream),
		duplex: method === "GET" || method === "HEAD" ? undefined : "half",
		headers,
		method,
		// 3xx responses must reach the browser untouched; following them here
		// breaks the response.redirected/response.url contract the client
		// router relies on, diverging dev from production.
		redirect: "manual",
	} as RequestInit & {
		duplex?: "half";
	});
}
