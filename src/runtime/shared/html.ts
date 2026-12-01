const HTML_RESULT_TOKEN = Symbol("htmlResultToken");
const HTML_RESULT_BRAND = Symbol.for("elemental.htmlResult");
const SAFE_HTML_BRAND = Symbol.for("elemental.safeHtml");
const CSS_TEXT_BRAND = Symbol.for("elemental.cssText");
const DEFERRED_HTML_BRAND = Symbol.for("elemental.deferredHtml");
const DEFERRED_PARTS_KEY = Symbol.for("elemental.deferredParts");
const ATTRIBUTE_ASSIGNMENT_PATTERN = /[^\s"'<>/=]+(?:\s*=\s*)$/;
const DIRECT_HTML_RESULT_CONSTRUCTION_ERROR =
	"HtmlResult cannot be constructed directly. Use html`...` or safeHtml().";
const DEFERRED_CONTEXT_ERROR =
	"deferred() content can only be interpolated as element content, not inside a tag, attribute, or <style>.";
const DEFERRED_SHADOW_DOM_ERROR =
	"deferred() content cannot be placed inside declarativeShadowDom(); defer the shadow host instead.";

/** Tag name of the light-DOM placeholder that wraps a deferred fallback. */
export const DEFERRED_PLACEHOLDER_TAG = "elemental-deferred";
/** Tag name of the parser-time trigger that swaps streamed content in. */
export const DEFERRED_FILL_TAG = "elemental-deferred-fill";

type RawTextElement = "style";

export type SafeHtmlValue = {
	readonly value: string;
	readonly [SAFE_HTML_BRAND]: true;
};

export type CssTextValue = {
	readonly raw: string;
	readonly [CSS_TEXT_BRAND]: true;
	toString(): string;
	valueOf(): string;
};

export type DeclarativeShadowDomStyle = CSSStyleSheet | HtmlRenderable;

export interface DeclarativeShadowDomOptions {
	content: HtmlRenderable;
	styles?: DeclarativeShadowDomStyle | DeclarativeShadowDomStyle[];
	mode?: "closed" | "open";
	delegatesFocus?: boolean;
	clonable?: boolean;
	serializable?: boolean;
}

export type HtmlRenderable =
	| CssTextValue
	| HtmlResult
	| SafeHtmlValue
	| string
	| number
	| bigint
	| boolean
	| null
	| undefined
	| HtmlRenderable[];

type QuoteCharacter = '"' | "'";

interface TemplateParserState {
	inTag: boolean;
	quote: QuoteCharacter | null;
	rawTextElement: RawTextElement | null;
	tagBuffer: string;
}

interface TemplateSlotMetadata {
	escapeUnquotedAttributeValue: boolean;
	inTag: boolean;
	quoteAttributeValue: boolean;
	rawTextElement: RawTextElement | null;
}

const DEFAULT_TEMPLATE_SLOT_METADATA: TemplateSlotMetadata = {
	escapeUnquotedAttributeValue: false,
	inTag: false,
	quoteAttributeValue: false,
	rawTextElement: null,
};

// Static template strings are identity-stable per call site, so the parser
// only needs to run once per template rather than on every render.
const templateSlotMetadataCache = new WeakMap<TemplateStringsArray, TemplateSlotMetadata[]>();

export interface DeferredOptions {
	/** Rendered in place immediately and kept if the content never arrives. */
	fallback?: HtmlRenderable;
	/** Rendered instead of the content when its promise rejects. */
	error?: HtmlRenderable | ((error: unknown) => HtmlRenderable);
}

type DeferredSettlement =
	| { content: HtmlRenderable; ok: true }
	| { content: HtmlRenderable; error: unknown; handled: boolean; ok: false };

interface DeferredHtmlPart {
	readonly [DEFERRED_HTML_BRAND]: true;
	readonly fallback: HtmlRenderable;
	readonly settled: Promise<DeferredSettlement>;
}

type HtmlPart = string | DeferredHtmlPart;

export interface RenderDeferredOptions {
	/** Receives rejections from deferred content that has no `error` renderer. */
	onError?: (error: unknown) => void;
}

// Results that contain deferred content carry their ordered parts under a
// global symbol (route bundles and the server runtime each bundle their own
// copy of this module); plain results stay a single string.
type HtmlResultWithParts = HtmlResult & { readonly [DEFERRED_PARTS_KEY]?: readonly HtmlPart[] };

function getDeferredParts(result: HtmlResult): readonly HtmlPart[] | undefined {
	return (result as HtmlResultWithParts)[DEFERRED_PARTS_KEY];
}

export class HtmlResult {
	readonly [HTML_RESULT_BRAND] = true;
	readonly value: string;

	constructor(value: string, token?: symbol) {
		if (token !== HTML_RESULT_TOKEN) {
			throw new TypeError(DIRECT_HTML_RESULT_CONSTRUCTION_ERROR);
		}

		this.value = value;
	}

	toString(): string {
		return this.value;
	}
}

/**
 * Tagged template for rendering HTML with automatic escaping.
 *
 * Interpolated values are escaped by default unless wrapped in `safeHtml()`.
 * Attribute values are automatically quoted. Arrays are flattened.
 * Null, undefined, and false are ignored.
 *
 * @example
 * ```ts
 * const name = "<script>";
 * html`<p>Hello ${name}</p>` // <p>Hello &lt;script&gt;</p>
 *
 * html`<div class=${className}>...</div>` // <div class="value">...</div>
 * ```
 */
export function html(strings: TemplateStringsArray, ...values: HtmlRenderable[]): HtmlResult {
	const slotMetadata = getTemplateSlotMetadata(strings);
	let output = "";
	let parts: HtmlPart[] | undefined;

	for (let index = 0; index < strings.length; index += 1) {
		output += strings[index] ?? "";

		if (index < values.length) {
			const value = values[index];
			const metadata = slotMetadata[index] ?? DEFAULT_TEMPLATE_SLOT_METADATA;

			if (containsDeferred(value)) {
				if (metadata.inTag || metadata.rawTextElement !== null) {
					throw new TypeError(DEFERRED_CONTEXT_ERROR);
				}

				parts ??= [];
				parts.push(output, ...collectHtmlParts(value));
				output = "";
				continue;
			}

			output += renderTemplateValue(value, metadata);
		}
	}

	if (parts === undefined) {
		return createHtmlResult(output);
	}

	parts.push(output);

	return createHtmlResultFromParts(parts);
}

/**
 * Renders `fallback` immediately and streams the resolved `content` into its
 * place once the promise settles, without blocking the rest of the document.
 *
 * Full document responses flush the shell first and append each resolved
 * chunk before `</body>` in completion order (out-of-order streaming). Router
 * payloads for client navigation resolve deferred content in place instead.
 *
 * @example
 * ```ts
 * export async function loader() {
 *   return { reviews: fetchReviews() };
 * }
 *
 * export default function product({ data }: RouteProps) {
 *   return html`<section>
 *     ${deferred(data.reviews.then(renderReviews), { fallback: html`<p>Loading…</p>` })}
 *   </section>`;
 * }
 * ```
 */
export function deferred(
	content: PromiseLike<HtmlRenderable> | HtmlRenderable,
	options: DeferredOptions = {},
): HtmlResult {
	// Settling eagerly into a tagged result means a rejection is always
	// observed, even when the result is only ever rendered synchronously.
	const settled = Promise.resolve(content).then(
		(resolvedContent): DeferredSettlement => ({ content: resolvedContent, ok: true }),
		(error: unknown): DeferredSettlement => renderDeferredError(options, error),
	);
	const part: DeferredHtmlPart = {
		[DEFERRED_HTML_BRAND]: true,
		fallback: options.fallback,
		settled,
	};

	return createHtmlResultFromParts([part]);
}

function getTemplateSlotMetadata(strings: TemplateStringsArray): TemplateSlotMetadata[] {
	const cached = templateSlotMetadataCache.get(strings);

	if (cached !== undefined) {
		return cached;
	}

	const slotMetadata = computeTemplateSlotMetadata(strings);

	templateSlotMetadataCache.set(strings, slotMetadata);

	return slotMetadata;
}

function computeTemplateSlotMetadata(strings: TemplateStringsArray): TemplateSlotMetadata[] {
	const parserState: TemplateParserState = {
		inTag: false,
		quote: null,
		rawTextElement: null,
		tagBuffer: "",
	};
	const slotMetadata: TemplateSlotMetadata[] = [];

	for (let index = 0; index < strings.length - 1; index += 1) {
		updateTemplateParserState(parserState, strings[index] ?? "");

		const quoteAttributeValue = shouldQuoteAttributeValue(
			strings[index] ?? "",
			strings[index + 1] ?? "",
			parserState,
		);

		slotMetadata.push({
			escapeUnquotedAttributeValue:
				parserState.inTag && parserState.quote === null && !quoteAttributeValue,
			inTag: parserState.inTag,
			quoteAttributeValue,
			rawTextElement: parserState.rawTextElement,
		});
	}

	return slotMetadata;
}

/**
 * Wraps raw CSS text for server-side use.
 * This is used internally by the CSS module plugin on the server.
 */
export function cssText(value: string): CssTextValue {
	return {
		[CSS_TEXT_BRAND]: true,
		raw: value,
		toString() {
			return value;
		},
		valueOf() {
			return value;
		},
	};
}

/**
 * Renders a Declarative Shadow DOM template.
 *
 * `content` is rendered with the same escaped-by-default semantics as `html`.
 * `styles` entries are wrapped in `<style>` tags, so server CSS imports branded
 * with `cssText()` are emitted as raw CSS while plain strings remain escaped.
 */
export function declarativeShadowDom(options: DeclarativeShadowDomOptions): HtmlResult {
	if (containsDeferred(options.content) || containsDeferred(options.styles as HtmlRenderable)) {
		throw new TypeError(DEFERRED_SHADOW_DOM_ERROR);
	}

	const mode = options.mode ?? "open";
	const attributes = [
		`shadowrootmode="${mode}"`,
		options.delegatesFocus ? "shadowrootdelegatesfocus" : undefined,
		options.clonable ? "shadowrootclonable" : undefined,
		options.serializable ? "shadowrootserializable" : undefined,
	].filter((attribute): attribute is string => attribute !== undefined);
	const styles = normalizeDeclarativeShadowDomStyles(options.styles)
		.filter((style): style is HtmlRenderable => !isCssStyleSheetValue(style))
		.map(
			(style) =>
				html`<style>
					${style}
				</style>`,
		);

	return createHtmlResult(
		`<template ${attributes.join(" ")}>${renderToString(styles)}${renderToString(options.content)}</template>`,
	);
}

/**
 * Marks a string as trusted HTML that should bypass escaping.
 *
 * **Warning**: Only use with content you trust. No sanitization is performed.
 * Values wrapped with `safeHtml()` can later flow into privileged client-side HTML
 * sinks such as route outlet replacement and managed `<head>` updates.
 * Improper use can therefore become a DOM XSS vulnerability.
 *
 * @example
 * ```ts
 * const trustedMarkup = "<strong>Safe</strong>";
 * html`<div>${safeHtml(trustedMarkup)}</div>` // <div><strong>Safe</strong></div>
 * ```
 */
export function safeHtml(value: string): SafeHtmlValue {
	return {
		[SAFE_HTML_BRAND]: true,
		value,
	};
}

/**
 * Converts an HtmlRenderable value to a string.
 * This is used internally by the rendering pipeline.
 *
 * Deferred content renders its fallback; use `renderToStringAsync()` or
 * `renderToReadableStream()` to include resolved deferred content.
 */
export function renderToString(value: HtmlRenderable): string {
	return [...renderRenderableChunks(value)].join("");
}

/**
 * Returns true when the value contains `deferred()` content anywhere in its
 * element-content tree.
 */
export function containsDeferred(value: HtmlRenderable): boolean {
	if (Array.isArray(value)) {
		return value.some((entry) => containsDeferred(entry));
	}

	return isHtmlResult(value) && getDeferredParts(value) !== undefined;
}

/**
 * Renders a value to a string, awaiting deferred content and placing it in
 * document order. Used for router payloads, where the client swaps a complete
 * outlet rather than consuming a progressive document.
 */
export async function renderToStringAsync(
	value: HtmlRenderable,
	options: RenderDeferredOptions = {},
): Promise<string> {
	let output = "";

	for (const part of collectHtmlParts(value)) {
		if (typeof part === "string") {
			output += part;
			continue;
		}

		const content = await resolveDeferredPart(part, options);

		output += await renderToStringAsync(content, options);
	}

	return output;
}

/**
 * Streams a value as UTF-8, flushing everything except deferred content
 * immediately. Each deferred region is emitted as a placeholder holding its
 * fallback; resolved content is appended before `</body>` (or at the end of a
 * fragment) in completion order and swapped into its placeholder while the
 * document is still parsing.
 */
export function renderToReadableStream(
	value: HtmlRenderable,
	options: RenderDeferredOptions = {},
): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	const { head, tail } = splitDocumentTail(collectHtmlParts(value));
	// A rejection without an error renderer is marked `skip`: no fill is
	// emitted, so the fallback stays in place untouched.
	const ready: { content: HtmlRenderable; id: number; skip: boolean }[] = [];
	let wake: (() => void) | undefined;
	let cancelled = false;
	let emittedRuntime = false;
	let nextId = 0;
	let pending = 0;
	let shellSent = false;

	const emit = (parts: readonly HtmlPart[]): string => {
		let output = "";

		for (const part of parts) {
			if (typeof part === "string") {
				output += part;
				continue;
			}

			const id = nextId;
			nextId += 1;
			pending += 1;

			void part.settled.then((settlement) => {
				if (!settlement.ok && !settlement.handled) {
					options.onError?.(settlement.error);
					ready.push({ content: undefined, id, skip: true });
				} else {
					ready.push({ content: settlement.content, id, skip: false });
				}

				wake?.();
			});

			if (!emittedRuntime) {
				emittedRuntime = true;
				output += DEFERRED_RUNTIME_MARKUP;
			}

			output += `<${DEFERRED_PLACEHOLDER_TAG} data-elemental-deferred="${id}">${renderToString(part.fallback)}</${DEFERRED_PLACEHOLDER_TAG}>`;
		}

		return output;
	};

	return new ReadableStream<Uint8Array>({
		cancel() {
			cancelled = true;
			wake?.();
		},
		async pull(controller) {
			if (!shellSent) {
				shellSent = true;
				controller.enqueue(encoder.encode(emit(head)));

				if (pending > 0) {
					return;
				}
			}

			while (ready.length === 0 && pending > 0 && !cancelled) {
				await new Promise<void>((resolve) => {
					wake = resolve;
				});
				wake = undefined;
			}

			if (cancelled) {
				return;
			}

			let output = "";

			for (const { content, id, skip } of ready.splice(0)) {
				pending -= 1;

				if (skip) {
					continue;
				}

				output +=
					`<template data-elemental-deferred-content="${id}">${emit(collectHtmlParts(content))}</template>` +
					`<${DEFERRED_FILL_TAG} data-target="${id}"></${DEFERRED_FILL_TAG}>`;
			}

			if (pending === 0) {
				output += tail;
			}

			if (output.length > 0) {
				controller.enqueue(encoder.encode(output));
			}

			if (pending === 0) {
				controller.close();
			}
		},
	});
}

/**
 * Escapes HTML special characters to prevent XSS attacks.
 *
 * Escapes: &, <, >, ", '
 *
 * This is used internally by the `html` tagged template.
 */
export function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function createHtmlResult(value: string): HtmlResult {
	return new HtmlResult(value, HTML_RESULT_TOKEN);
}

function createHtmlResultFromParts(parts: readonly HtmlPart[]): HtmlResult {
	const merged: HtmlPart[] = [];
	let fallbackMarkup = "";

	for (const part of parts) {
		const previous = merged.at(-1);

		if (typeof part === "string") {
			fallbackMarkup += part;

			if (typeof previous === "string") {
				merged[merged.length - 1] = previous + part;
			} else if (part.length > 0) {
				merged.push(part);
			}

			continue;
		}

		fallbackMarkup += renderToString(part.fallback);
		merged.push(part);
	}

	const result = createHtmlResult(fallbackMarkup);

	if (merged.some((part) => typeof part !== "string")) {
		Object.defineProperty(result, DEFERRED_PARTS_KEY, { value: merged });
	}

	return result;
}

// Flattens a content-position value into ordered string and deferred parts,
// escaping primitives exactly as an element-content interpolation would.
function collectHtmlParts(value: HtmlRenderable): HtmlPart[] {
	if (Array.isArray(value)) {
		return value.flatMap((entry) => collectHtmlParts(entry));
	}

	if (isHtmlResult(value)) {
		return [...(getDeferredParts(value) ?? [value.value])];
	}

	return [renderRenderable(value)];
}

function renderDeferredError(options: DeferredOptions, error: unknown): DeferredSettlement {
	if (options.error === undefined) {
		return { content: options.fallback, error, handled: false, ok: false };
	}

	try {
		const content = typeof options.error === "function" ? options.error(error) : options.error;

		return { content, error, handled: true, ok: false };
	} catch (renderError) {
		return { content: options.fallback, error: renderError, handled: false, ok: false };
	}
}

async function resolveDeferredPart(
	part: DeferredHtmlPart,
	options: RenderDeferredOptions,
): Promise<HtmlRenderable> {
	const settlement = await part.settled;

	if (!settlement.ok && !settlement.handled) {
		options.onError?.(settlement.error);
	}

	return settlement.content;
}

// Streamed chunks belong inside <body>, so a document's closing tags are held
// back until every deferred region has been flushed.
function splitDocumentTail(parts: readonly HtmlPart[]): { head: HtmlPart[]; tail: string } {
	for (let index = parts.length - 1; index >= 0; index -= 1) {
		const part = parts[index];

		if (typeof part !== "string") {
			continue;
		}

		const bodyCloseIndex = part.toLowerCase().lastIndexOf("</body>");

		if (bodyCloseIndex === -1) {
			continue;
		}

		const head = parts.slice(0, index);

		head.push(part.slice(0, bodyCloseIndex));

		return {
			head,
			tail: renderToStringParts([part.slice(bodyCloseIndex), ...parts.slice(index + 1)]),
		};
	}

	return { head: [...parts], tail: "" };
}

function renderToStringParts(parts: readonly HtmlPart[]): string {
	return parts
		.map((part) => (typeof part === "string" ? part : renderToString(part.fallback)))
		.join("");
}

// Defines the fill element before the first placeholder. Custom elements
// created by the parser run connectedCallback immediately, so each streamed
// <template> is swapped in as soon as its trailing fill element is parsed,
// long before deferred module scripts execute. Moving the template content
// keeps any declarative shadow roots the parser already attached inside it;
// browsers that left `shadowrootmode` templates unattached re-parse the
// markup with setHTMLUnsafe() so the shadow roots still attach.
const DEFERRED_RUNTIME_MARKUP = `<style>${DEFERRED_PLACEHOLDER_TAG}{display:contents}</style><script>customElements.get("${DEFERRED_FILL_TAG}")||customElements.define("${DEFERRED_FILL_TAG}",class extends HTMLElement{connectedCallback(){const i=this.dataset.target,t=this.previousElementSibling,h=document.querySelector('${DEFERRED_PLACEHOLDER_TAG}[data-elemental-deferred="'+i+'"]');if(t instanceof HTMLTemplateElement&&t.dataset.elementalDeferredContent===i){if(h){if(t.content.querySelector("template[shadowrootmode]")&&typeof h.setHTMLUnsafe=="function"){h.setHTMLUnsafe(t.innerHTML);h.replaceWith(...h.childNodes)}else h.replaceWith(t.content)}t.remove()}this.remove()}})</script>`;

function normalizeDeclarativeShadowDomStyles(
	styles: DeclarativeShadowDomOptions["styles"],
): DeclarativeShadowDomStyle[] {
	if (styles === undefined) {
		return [];
	}

	return Array.isArray(styles) ? styles : [styles];
}

function isCssStyleSheetValue(value: DeclarativeShadowDomStyle): value is CSSStyleSheet {
	return typeof CSSStyleSheet === "function" && value instanceof CSSStyleSheet;
}

function isHtmlResult(value: HtmlRenderable): value is HtmlResult {
	return typeof value === "object" && value !== null && HTML_RESULT_BRAND in value;
}

function isSafeHtmlValue(value: HtmlRenderable): value is SafeHtmlValue {
	return typeof value === "object" && value !== null && SAFE_HTML_BRAND in value;
}

function isCssTextValue(value: HtmlRenderable): value is CssTextValue {
	return typeof value === "object" && value !== null && CSS_TEXT_BRAND in value;
}

function renderTemplateValue(value: HtmlRenderable, options: TemplateSlotMetadata): string {
	const renderedValue = renderRenderable(value, {
		rawTextElement: options.rawTextElement,
	});

	if (options.quoteAttributeValue) {
		return `"${renderedValue}"`;
	}

	if (options.escapeUnquotedAttributeValue && !isHtmlResult(value) && !isSafeHtmlValue(value)) {
		return escapeUnquotedAttributeValue(renderedValue);
	}

	return renderedValue;
}

// An interpolation inside a tag but outside quotes (e.g. html`<div class=btn-${x}>`)
// cannot be wrapped in quotes after the fact, so characters that would end the
// attribute value or start a new attribute are emitted as character references.
function escapeUnquotedAttributeValue(value: string): string {
	return value.replace(/[\t\n\f\r =`]/gu, (character) => `&#${character.charCodeAt(0)};`);
}

function renderRenderable(
	value: HtmlRenderable,
	context: {
		rawTextElement?: RawTextElement | null;
	} = {},
): string {
	return [...renderRenderableChunks(value, context)].join("");
}

function* renderRenderableChunks(
	value: HtmlRenderable,
	context: {
		rawTextElement?: RawTextElement | null;
	} = {},
): Generator<string> {
	if (isHtmlResult(value)) {
		yield value.value;
		return;
	}

	if (isSafeHtmlValue(value)) {
		yield value.value;
		return;
	}

	if (isCssTextValue(value)) {
		// `\3C ` is a CSS escape for `<`. The trailing space keeps the next
		// character from being consumed, so `</style` cannot close the element.
		yield context.rawTextElement === "style"
			? value.raw.replaceAll("<", "\\3C ")
			: escapeHtml(value.raw);
		return;
	}

	if (Array.isArray(value)) {
		for (const entry of value) {
			yield* renderRenderableChunks(entry, context);
		}

		return;
	}

	if (value === false || value === null || value === undefined) {
		return;
	}

	yield escapeHtml(String(value));
}

function shouldQuoteAttributeValue(
	previousString: string,
	nextString: string,
	parserState: TemplateParserState,
): boolean {
	if (!parserState.inTag || parserState.quote !== null) {
		return false;
	}

	if (!ATTRIBUTE_ASSIGNMENT_PATTERN.test(previousString)) {
		return false;
	}

	if (nextString.length === 0) {
		return true;
	}

	return /^[\s/>]/.test(nextString);
}

function updateTemplateParserState(parserState: TemplateParserState, segment: string): void {
	let index = 0;

	while (index < segment.length) {
		if (parserState.rawTextElement !== null && !parserState.inTag) {
			const closingTagIndex = segment
				.toLowerCase()
				.indexOf(`</${parserState.rawTextElement}`, index);

			if (closingTagIndex === -1) {
				return;
			}

			index = closingTagIndex;
		}

		const character = segment[index];

		if (parserState.quote !== null) {
			parserState.tagBuffer += character;

			if (character === parserState.quote) {
				parserState.quote = null;
			}

			index += 1;
			continue;
		}

		if (character === "<") {
			parserState.inTag = true;
			parserState.tagBuffer = "<";
			index += 1;
			continue;
		}

		if (character === ">") {
			if (parserState.inTag) {
				parserState.tagBuffer += character;
				finalizeParsedTag(parserState);
			}

			parserState.inTag = false;
			index += 1;
			continue;
		}

		if (!parserState.inTag) {
			index += 1;
			continue;
		}

		if (character === '"' || character === "'") {
			parserState.quote = character;
		}

		parserState.tagBuffer += character;
		index += 1;
	}
}

function finalizeParsedTag(parserState: TemplateParserState): void {
	const tagMatch = parserState.tagBuffer.match(/^<\s*(\/)?\s*([a-zA-Z][^\s/>]*)/u);

	if (tagMatch === null) {
		parserState.tagBuffer = "";
		return;
	}

	const isClosingTag = tagMatch[1] === "/";
	const tagName = tagMatch[2].toLowerCase();
	const isSelfClosingTag = /\/\s*>$/u.test(parserState.tagBuffer);

	if (tagName === "style") {
		if (isClosingTag) {
			parserState.rawTextElement = null;
		} else if (!isSelfClosingTag) {
			parserState.rawTextElement = "style";
		}
	}

	parserState.tagBuffer = "";
}
