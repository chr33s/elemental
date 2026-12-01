import { declarativeShadowDom, deferred, html, type RouteProps } from "elemental";

interface StreamingData {
	forecast: Promise<string[]>;
	headline: string;
	outage: Promise<never>;
	stats: Promise<{ visitors: number }>;
}

export function head() {
	return html`<title>Streaming</title>`;
}

export class StreamBadge extends HTMLElement {
	static tagName = "stream-badge";

	connectedCallback() {
		this.dataset.upgraded = "true";
	}
}

export default function streaming(props: RouteProps) {
	const data = props.data as unknown as StreamingData;

	return html`<section>
		<h1>${data.headline}</h1>
		<p id="stream-shell">Shell rendered before slow data.</p>
		<div id="stream-stats">
			${deferred(
				data.stats.then(
					(stats) =>
						html`<p id="stream-stats-ready">
							Visitors: ${stats.visitors} <stream-badge>badge</stream-badge>
						</p>`,
				),
				{ fallback: html`<p id="stream-stats-fallback">Loading stats…</p>` },
			)}
		</div>
		<div id="stream-forecast">
			${deferred(
				data.forecast.then(
					(days) =>
						html`<stream-card id="stream-card"
							>${declarativeShadowDom({
								content: html`<ul part="list">
									${days.map((day) => html`<li>${day}</li>`)}
								</ul>`,
							})}</stream-card
						>`,
				),
				{ fallback: html`<p id="stream-forecast-fallback">Loading forecast…</p>` },
			)}
		</div>
		<div id="stream-outage">
			${deferred(data.outage, {
				error: (error) =>
					html`<p id="stream-outage-error" role="alert">${(error as Error).message}</p>`,
				fallback: html`<p>Checking inventory…</p>`,
			})}
		</div>
	</section>`;
}
