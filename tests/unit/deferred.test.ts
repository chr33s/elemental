import { declarativeShadowDom, deferred, html, renderToString } from "elemental";
import { describe, expect, it, vi } from "vitest";
import { createDevClientInjectionStream } from "../../src/dev/classify.ts";
import {
	containsDeferred,
	renderToReadableStream,
	renderToStringAsync,
} from "../../src/runtime/shared/html.ts";
import { htmlResponse } from "../../src/runtime/shared/responses.ts";

describe("deferred", () => {
	it("renders its fallback when rendered synchronously", () => {
		const result = html`<section>
			${deferred(new Promise(() => {}), { fallback: html`<p>Loading</p>` })}
		</section>`;

		expect(compactHtml(renderToString(result))).toBe("<section><p>Loading</p></section>");
		expect(containsDeferred(result)).toBe(true);
		expect(containsDeferred(html`<p>plain</p>`)).toBe(false);
	});

	it("survives composition through nested templates and arrays", () => {
		const inner = deferred(Promise.resolve("<b>"));
		const composed = html`<main>${[html`<p>a</p>`, html`<div>${inner}</div>`]}</main>`;

		expect(containsDeferred(composed)).toBe(true);
		expect(containsDeferred(html`${composed}`)).toBe(true);
	});

	it("rejects deferred content in tag, attribute, and style positions", () => {
		const value = deferred(Promise.resolve("x"));

		expect(() => html`<div title=${value}></div>`).toThrow(TypeError);
		expect(() => html`<div title="${value}"></div>`).toThrow(TypeError);
		expect(
			() =>
				html`<style>
					${value}
				</style>`,
		).toThrow(TypeError);
	});

	it("rejects deferred content inside declarative shadow DOM", () => {
		expect(() => declarativeShadowDom({ content: deferred(Promise.resolve("x")) })).toThrow(
			"deferred() content cannot be placed inside declarativeShadowDom()",
		);
	});

	it("does not leak unhandled rejections when never awaited", async () => {
		const unhandled = vi.fn<(reason: unknown) => void>();

		process.on("unhandledRejection", unhandled);
		renderToString(html`${deferred(Promise.reject(new Error("boom")))}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
		process.off("unhandledRejection", unhandled);

		expect(unhandled).not.toHaveBeenCalled();
	});
});

describe("renderToStringAsync", () => {
	it("resolves deferred content in document order with escaping", async () => {
		const slow = deferred(delay(20, html`<p>${"<slow>"}</p>`), { fallback: "…" });
		const fast = deferred(delay(1, "fast & loose"), { fallback: "…" });

		expect(await renderToStringAsync(html`<div>${slow}${fast}</div>`)).toBe(
			"<div><p>&lt;slow&gt;</p>fast &amp; loose</div>",
		);
	});

	it("resolves nested deferred content", async () => {
		const nested = deferred(
			Promise.resolve(
				html`<ul>
					${deferred(Promise.resolve(html`<li>deep</li>`))}
				</ul>`,
			),
		);

		expect(compactHtml(await renderToStringAsync(nested))).toBe("<ul><li>deep</li></ul>");
	});

	it("renders error content and reports unhandled rejections", async () => {
		const onError = vi.fn<(error: unknown) => void>();
		const failure = new Error("unavailable");
		const handled = deferred(Promise.reject(failure), {
			error: (error) => html`<p>${(error as Error).message}</p>`,
		});
		const unhandled = deferred(Promise.reject(failure), { fallback: html`<p>Loading</p>` });

		expect(await renderToStringAsync(html`${handled}${unhandled}`, { onError })).toBe(
			"<p>unavailable</p><p>Loading</p>",
		);
		expect(onError).toHaveBeenCalledTimes(1);
		expect(onError).toHaveBeenCalledWith(failure);
	});
});

describe("renderToReadableStream", () => {
	it("flushes the shell before deferred content resolves", async () => {
		let resolveContent!: (value: string) => void;
		const document = html`<body>
			<main>
				${deferred(new Promise<string>((resolve) => (resolveContent = resolve)), { fallback: html`<p>Loading</p>` })}
			</main>
		</body>`;
		const reader = renderToReadableStream(document).getReader();
		const decoder = new TextDecoder();
		const shell = decoder.decode((await reader.read()).value);

		expect(shell).toContain(
			'<elemental-deferred data-elemental-deferred="0"><p>Loading</p></elemental-deferred>',
		);
		expect(shell).toContain('customElements.define("elemental-deferred-fill"');
		expect(shell).not.toContain("</body>");

		resolveContent("Ready");

		let rest = "";

		for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
			rest += decoder.decode(chunk.value);
		}

		expect(rest).toContain(
			'<template data-elemental-deferred-content="0">Ready</template><elemental-deferred-fill data-target="0"></elemental-deferred-fill>',
		);
		expect(rest.trimEnd().endsWith("</body>")).toBe(true);
	});

	it("emits resolved content in completion order before the closing body tag", async () => {
		const document = [
			html`<p>start</p>`,
			deferred(delay(30, "slow")),
			deferred(delay(1, "fast")),
			html`<p>end</p>`,
		];
		const output = await readAll(
			renderToReadableStream([
				html`<body>
					${document}
				</body>`,
				html`<footer>after</footer>`,
			]),
		);

		expect(output.indexOf('content="1">fast')).toBeLessThan(output.indexOf('content="0">slow'));
		expect(output.indexOf('content="0">slow')).toBeLessThan(output.indexOf("</body>"));
		expect(output.trimEnd().endsWith("<footer>after</footer>")).toBe(true);
		expect(output.match(/customElements\.define/g)).toHaveLength(1);
	});

	it("streams nested deferred content inside its parent's template", async () => {
		const output = await readAll(
			renderToReadableStream(
				deferred(
					Promise.resolve(
						html`<ul>
							${deferred(delay(5, html`<li>deep</li>`))}
						</ul>`,
					),
				),
			),
		);

		expect(compactHtml(output)).toContain(
			'<template data-elemental-deferred-content="0"><ul><elemental-deferred data-elemental-deferred="1"></elemental-deferred></ul></template>',
		);
		expect(output).toContain(
			'<template data-elemental-deferred-content="1"><li>deep</li></template>',
		);
	});

	it("leaves the fallback in place and reports rejections without an error renderer", async () => {
		const onError = vi.fn<(error: unknown) => void>();
		const output = await readAll(
			renderToReadableStream(deferred(Promise.reject(new Error("nope")), { fallback: "wait" }), {
				onError,
			}),
		);

		expect(onError).toHaveBeenCalledOnce();
		expect(output).toContain(
			'<elemental-deferred data-elemental-deferred="0">wait</elemental-deferred>',
		);
		expect(output).not.toContain("<template data-elemental-deferred-content");
	});
});

describe("htmlResponse", () => {
	it("streams only when the body contains deferred content", async () => {
		const plain = htmlResponse(html`<p>plain</p>`);
		const streamed = htmlResponse(html`<p>${deferred(Promise.resolve("later"))}</p>`);

		expect(plain.headers.get("x-accel-buffering")).toBeNull();
		expect(await plain.text()).toBe("<p>plain</p>");
		expect(streamed.headers.get("x-accel-buffering")).toBe("no");
		expect(await streamed.text()).toContain('data-elemental-deferred-content="0">later</template>');
	});
});

describe("createDevClientInjectionStream", () => {
	it("injects into the head and passes later chunks through unchanged", async () => {
		const encoder = new TextEncoder();
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode("<html><head><title>x</ti"));
				controller.enqueue(encoder.encode("tle></head><body>shell"));
				controller.enqueue(encoder.encode("<p>late</p></body></html>"));
				controller.close();
			},
		});
		const output = await readAll(source.pipeThrough(createDevClientInjectionStream("/dev.js")));

		expect(output).toBe(
			'<html><head><title>x</title><script data-elemental-dev-client="true" type="module" src="/dev.js"></script></head><body>shell<p>late</p></body></html>',
		);
	});
});

function delay<T>(milliseconds: number, value: T): Promise<T> {
	return new Promise((resolve) => setTimeout(() => resolve(value), milliseconds));
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
	return new Response(stream).text();
}

function compactHtml(value: string): string {
	return value.replaceAll(/>\s+</g, "><").trim();
}
