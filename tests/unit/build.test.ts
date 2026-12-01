import { execFile } from "node:child_process";
import { access, cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import type { DiscoveredRoute } from "../../src/build/discover.ts";
import { discoverRoutes } from "../../src/build/discover.ts";
import { buildFrameworkPackage, buildProject } from "../../src/build/index.ts";
import type { BuildManifest } from "../../src/build/manifest.ts";
import { handleElementalRequest } from "../../src/runtime/server/app.ts";
import { toPosixPath } from "../../src/shared/path-utils.ts";
import { writeRouteModule } from "./test-helpers/app-fixture.ts";

const rootDir = fileURLToPath(new URL("../../", import.meta.url));
const temporaryPaths = new Set<string>();
const execFileAsync = promisify(execFile);

afterEach(async () => {
	await Promise.all(
		[...temporaryPaths].map((temporaryPath) =>
			rm(temporaryPath, {
				force: true,
				recursive: true,
			}),
		),
	);

	temporaryPaths.clear();
});

describe("buildProject", () => {
	it("discovers routes and writes phase 3 graph metadata into the manifest", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-app-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";

export default function index() {
  return html\`<main>Home</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"layout.ts",
			`import { html, type LayoutProps } from "elemental";

export default function layout(props: LayoutProps) {
  return html\`<body>${"${props.outlet}"}</body>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"layout.css",
			`body {
  color: tomato;
}
`,
		);
		await writeRouteModule(
			appDir,
			"error.ts",
			`import { html } from "elemental";

export default function errorBoundary() {
  return html\`<main>Error</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"error.server.ts",
			`import { html } from "elemental";

export default function serverErrorBoundary() {
  return html\`<main>Server Error</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			path.join("blog", "[slug]", "index.ts"),
			`import { html } from "elemental";

export default function blogPost() {
  return html\`<main>Blog post</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			path.join("docs", "[...parts]", "index.ts"),
			`import { html } from "elemental";

export default function docsPage() {
  return html\`<main>Docs page</main>\`;
}
`,
		);

		const result = await buildProject({
			appDir,
			outDir,
			rootDir,
		});

		expect(result.routes.map(summarizeRoute)).toEqual([
			{
				directoryPath: path.join(appDir, "blog", "[slug]"),
				errorBoundaries: [path.join(appDir, "error.ts")],
				filePath: path.join(appDir, "blog", "[slug]", "index.ts"),
				layoutStylesheets: [path.join(appDir, "layout.css")],
				layouts: [path.join(appDir, "layout.ts")],
				parsedSegments: [
					{ kind: "static", raw: "blog", value: "blog" },
					{ kind: "dynamic", raw: "[slug]", value: "slug" },
				],
				pattern: "/blog/:slug",
				segments: ["blog", "[slug]"],
				serverErrorBoundaries: [path.join(appDir, "error.server.ts")],
				serverFilePath: undefined,
			},
			{
				directoryPath: path.join(appDir, "docs", "[...parts]"),
				errorBoundaries: [path.join(appDir, "error.ts")],
				filePath: path.join(appDir, "docs", "[...parts]", "index.ts"),
				layoutStylesheets: [path.join(appDir, "layout.css")],
				layouts: [path.join(appDir, "layout.ts")],
				parsedSegments: [
					{ kind: "static", raw: "docs", value: "docs" },
					{ kind: "catchall", raw: "[...parts]", value: "parts" },
				],
				pattern: "/docs/*parts",
				segments: ["docs", "[...parts]"],
				serverErrorBoundaries: [path.join(appDir, "error.server.ts")],
				serverFilePath: undefined,
			},
			{
				directoryPath: appDir,
				errorBoundaries: [path.join(appDir, "error.ts")],
				filePath: path.join(appDir, "index.ts"),
				layoutStylesheets: [path.join(appDir, "layout.css")],
				layouts: [path.join(appDir, "layout.ts")],
				parsedSegments: [],
				pattern: "/",
				segments: [],
				serverErrorBoundaries: [path.join(appDir, "error.server.ts")],
				serverFilePath: undefined,
			},
		]);

		const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as BuildManifest;
		const relativeAppDir = toPosixPath(path.relative(rootDir, appDir));

		expect(manifest.appDir).toBe(relativeAppDir);
		expect(manifest.assets.clientEntry).toMatch(/^assets\/.+\.js$/u);
		expect(manifest.routes).toHaveLength(3);

		for (const route of manifest.routes) {
			expect(route).toMatchObject({
				errorBoundaries: [`${relativeAppDir}/error.ts`],
				layoutStylesheets: [`${relativeAppDir}/layout.css`],
				layouts: [`${relativeAppDir}/layout.ts`],
				serverErrorBoundaries: [`${relativeAppDir}/error.server.ts`],
			});
			expect(route.assets.css).toHaveLength(1);
			expect(route.assets.css[0]).toMatch(/^assets\/.+\.css$/u);
			expect(route.assets.js).toHaveLength(3);
			expect(route.browser.layouts).toHaveLength(1);
			expect(route.browser.errorBoundaries).toHaveLength(1);
			expect(route.browser.route).toMatch(/^assets\/.+\.js$/u);
			expect(route.server.layouts).toHaveLength(1);
			expect(route.server.route).toMatch(/^server\/.+\.js$/u);
			expect(route.server.serverErrorBoundaries).toHaveLength(1);
		}

		expect(manifest.routes.map((route) => route.pattern)).toEqual([
			"/blog/:slug",
			"/docs/*parts",
			"/",
		]);
		expect(result.clientFile).toBe(path.join(outDir, manifest.assets.clientEntry ?? ""));
		expect(result.serverFile).toBe(path.join(outDir, "server.js"));
	});

	it("discovers layout and error boundary ancestry in stable specificity order", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-routes-"));
		temporaryPaths.add(appDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";

export default function index() {
  return html\`<main>Home</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"layout.ts",
			`import { html, type LayoutProps } from "elemental";

export default function layout(props: LayoutProps) {
  return html\`<div>${"${props.outlet}"}</div>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"error.ts",
			`import { html } from "elemental";

export default function errorBoundary() {
  return html\`<main>Root error</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"error.server.ts",
			`import { html } from "elemental";

export default function serverErrorBoundary() {
  return html\`<main>Root server error</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			path.join("blog", "error.ts"),
			`import { html } from "elemental";

export default function blogErrorBoundary() {
  return html\`<main>Blog error</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			path.join("blog", "new", "index.ts"),
			`import { html } from "elemental";

export default function blogNew() {
  return html\`<main>Blog new</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			path.join("blog", "[slug]", "index.ts"),
			`import { html } from "elemental";

export default function blogPost() {
  return html\`<main>Blog post</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			path.join("dashboard", "layout.ts"),
			`import { html, type LayoutProps } from "elemental";

export default function dashboardLayout(props: LayoutProps) {
  return html\`<section>${"${props.outlet}"}</section>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			path.join("dashboard", "settings", "index.ts"),
			`import { html } from "elemental";

export default function settings() {
  return html\`<main>Settings</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			path.join("docs", "[...parts]", "index.ts"),
			`import { html } from "elemental";

export default function docsPage() {
  return html\`<main>Docs</main>\`;
}
`,
		);

		const routes = await discoverRoutes(appDir);

		expect(routes.map((route) => route.pattern)).toEqual([
			"/blog/new",
			"/blog/:slug",
			"/dashboard/settings",
			"/docs/*parts",
			"/",
		]);
		expect(routes.find((route) => route.pattern === "/dashboard/settings")).toMatchObject({
			layouts: [path.join(appDir, "layout.ts"), path.join(appDir, "dashboard", "layout.ts")],
		});
		expect(routes.find((route) => route.pattern === "/blog/:slug")).toMatchObject({
			errorBoundaries: [path.join(appDir, "error.ts"), path.join(appDir, "blog", "error.ts")],
			serverErrorBoundaries: [path.join(appDir, "error.server.ts")],
		});
	});

	it("rejects route server modules that mix a default export with loader or action", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-invalid-server-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-invalid-server-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";

export default function index() {
  return html\`<main>Home</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"index.server.ts",
			`export default async function route() {
  return new Response("ok");
}

export async function loader() {
  return { ok: true };
}
`,
		);

		await expect(
			buildProject({
				appDir,
				outDir,
				rootDir,
			}),
		).rejects.toThrow(/must not combine a default export with loader\(\)/u);
	});

	it("rejects invalid custom element exports", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-invalid-elements-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-invalid-elements-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";

export default function index() {
  return html\`<main>Home</main>\`;
}

export class BadElement extends HTMLElement {
  static tagName = "bad";
}
`,
		);

		await expect(
			buildProject({
				appDir,
				outDir,
				rootDir,
			}),
		).rejects.toThrow(/must use a tagName containing a hyphen/u);
	});

	it("rejects custom element exports from server-only modules", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-server-elements-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase3-server-elements-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";

export default function index() {
  return html\`<main>Home</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"index.server.ts",
			`export class ServerElement extends HTMLElement {
  static tagName = "el-server-only";
}
`,
		);

		await expect(
			buildProject({
				appDir,
				outDir,
				rootDir,
			}),
		).rejects.toThrow(/must not be exported from server-only module/u);
	});

	it("emits phase 4 browser and server assets with CSS target splitting", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase4-assets-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase4-assets-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";
import cardSheet from "./card.css";

export default function index() {
  const serverStyles =
    typeof window === "undefined" ? html\`<style>${"${cardSheet}"}</style>\` : html\`\`;

  return html\`${"${serverStyles}"}<fancy-card></fancy-card>\`;
}

export class FancyCard extends HTMLElement {
  static tagName = "fancy-card";

  connectedCallback() {
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    root.adoptedStyleSheets = [cardSheet];
  }
}
`,
		);
		await writeRouteModule(
			appDir,
			"card.css",
			`:host {
  color: tomato;
}
`,
		);
		await writeRouteModule(
			appDir,
			"layout.ts",
			`import { html, type LayoutProps } from "elemental";

export default function layout(props: LayoutProps) {
  return html\`<body>${"${props.outlet}"}</body>\`;
}

export class AppShellElement extends HTMLElement {
  static tagName = "app-shell";
}
`,
		);
		await writeRouteModule(
			appDir,
			"layout.css",
			`body {
  background: papayawhip;
}
`,
		);
		await writeRouteModule(
			appDir,
			"error.ts",
			`import { html } from "elemental";

export default function errorBoundary() {
  return html\`<main>Browser Boundary</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"error.server.ts",
			`import { html } from "elemental";

export default function serverErrorBoundary() {
  return html\`<main>Server Boundary</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"index.server.ts",
			`export async function loader() {
  return { secret: "server-only-value" };
}
`,
		);

		const result = await buildProject({
			appDir,
			outDir,
			rootDir,
		});
		const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as BuildManifest;
		const route = manifest.routes.find((entry) => entry.pattern === "/");

		expect(route).toBeDefined();
		expect(route?.assets.css).toHaveLength(1);
		expect(route?.assets.js).toHaveLength(3);
		expect(route?.server.routeServer).toMatch(/^server\/.+\.js$/u);

		const layoutCssText = await readFile(path.join(outDir, route?.assets.css[0] ?? ""), "utf8");
		expect(layoutCssText).toContain("background: papayawhip");

		const browserRouteText = await readFile(path.join(outDir, route?.browser.route ?? ""), "utf8");
		expect(browserRouteText).toContain("CSSStyleSheet");
		expect(browserRouteText).toContain("replaceSync");
		expect(browserRouteText).not.toContain("server-only-value");

		const serverRouteText = await readFile(path.join(outDir, route?.server.route ?? ""), "utf8");
		expect(serverRouteText).toContain(":host");
		expect(serverRouteText).not.toContain("HTMLElement");
		expect(serverRouteText).not.toContain("connectedCallback");

		const serverLayoutText = await readFile(
			path.join(outDir, route?.server.layouts[0] ?? ""),
			"utf8",
		);
		expect(serverLayoutText).not.toContain("HTMLElement");

		const routeServerText = await readFile(
			path.join(outDir, route?.server.routeServer ?? ""),
			"utf8",
		);
		expect(routeServerText).toContain("server-only-value");
	});

	it("builds apps that do not define a root route", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase5-no-root-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase5-no-root-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			path.join("about", "index.ts"),
			`import { html } from "elemental";

export default function about() {
  return html\`<main>About</main>\`;
}
`,
		);

		const result = await buildProject({
			appDir,
			outDir,
			rootDir,
		});
		const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as BuildManifest;

		expect(manifest.routes.map((route) => route.pattern)).toEqual(["/about"]);
	});

	it("rejects browser-reachable imports of server-only route modules", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase4-boundary-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase4-boundary-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";
import { secret } from "./support.ts";

export default function index() {
  return html\`<main>${"${secret}"}</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"support.ts",
			`import "./index.server.ts";

export const secret = "hidden";
`,
		);
		await writeRouteModule(
			appDir,
			"index.server.ts",
			`export async function loader() {
  return { ok: true };
}
`,
		);

		await expect(
			buildProject({
				appDir,
				outDir,
				rootDir,
			}),
		).rejects.toThrow(/must not import server-only module/u);
	});

	it("rejects browser-reachable imports of arbitrary server modules", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase4-db-server-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase4-db-server-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";
import { secret } from "./db.server.ts";

export default function index() {
  return html\`<main>${"${secret}"}</main>\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"db.server.ts",
			`export const secret = "database-secret";
`,
		);

		await expect(
			buildProject({
				appDir,
				outDir,
				rootDir,
			}),
		).rejects.toThrow(/must not import server-only module/u);
	});

	it("serves routes whose custom elements form a subclass chain", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase4-element-stubs-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase4-element-stubs-dist-"));

		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html } from "elemental";

export class BaseCard extends HTMLElement {
  static tagName = "base-card";
  connectedCallback() {}
}

export class FancyCard extends BaseCard {
  static tagName = "fancy-card";
}

export const AnonymousCard = class extends HTMLElement {
  static tagName = "anon-card";
};

export default function route() {
  return html\`<p>${"${BaseCard.name}"}:${"${FancyCard.name}"}:${"${AnonymousCard.name}"}</p>\`;
}
`,
		);

		const result = await buildProject({
			appDir,
			outDir,
			rootDir,
		});
		const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as BuildManifest;
		const response = await handleElementalRequest(new Request("http://example.com/"), {
			distDir: outDir,
			manifest,
		});
		const body = await response.text();

		expect(response.status).toBe(200);
		expect(body).toContain("BaseCard:FancyCard:AnonymousCard");
	});

	it("verifies package import and CLI entrypoints through built artifacts", async () => {
		const packageDir = await mkdtemp(path.join(rootDir, ".tmp-phase11-package-"));
		const consumerAppDir = path.join(packageDir, "consumer-app");

		temporaryPaths.add(packageDir);

		await Promise.all([
			cp(
				path.join(rootDir, "spec", "fixtures", "basic-app"),
				path.join(packageDir, "spec", "fixtures", "basic-app"),
				{
					recursive: true,
				},
			),
			cp(path.join(rootDir, "src"), path.join(packageDir, "src"), {
				recursive: true,
			}),
			readFile(path.join(rootDir, "package.json"), "utf8").then((contents) =>
				writeFile(path.join(packageDir, "package.json"), contents, "utf8"),
			),
		]);

		const packageJson = JSON.parse(
			await readFile(path.join(packageDir, "package.json"), "utf8"),
		) as {
			bin: { elemental: string };
			exports: { ".": { import: string } };
		};

		expect(packageJson.bin.elemental).toBe("./dist/cli.js");
		expect(packageJson.exports["."].import).toBe("./dist/index.js");

		await buildFrameworkPackage({
			rootDir: packageDir,
		});
		await buildProject({
			appDir: path.join("spec", "fixtures", "basic-app", "src"),
			rootDir: packageDir,
		});
		await writeRouteModule(
			consumerAppDir,
			path.join("src", "index.ts"),
			`import { html } from "elemental";

export default function home() {
  return html\`<main>Consumer app</main>\`;
}
`,
		);

		const importResult = await execFileAsync(
			process.execPath,
			[
				"--input-type=module",
				"-e",
				"const pkg = await import('elemental'); if (typeof pkg.html !== 'function' || typeof pkg.safeHtml !== 'function') throw new Error('missing exports'); console.log('ok');",
			],
			{
				cwd: packageDir,
			},
		);
		const cliResult = await execFileAsync(
			process.execPath,
			[path.join(packageDir, packageJson.bin.elemental), "build", "spec/fixtures/basic-app/src"],
			{
				cwd: packageDir,
			},
		);
		const consumerCliResult = await execFileAsync(
			process.execPath,
			[path.join(packageDir, packageJson.bin.elemental), "build"],
			{
				cwd: consumerAppDir,
			},
		);
		const consumerManifest = JSON.parse(
			await readFile(path.join(consumerAppDir, "dist", "manifest.json"), "utf8"),
		) as BuildManifest;

		expect(importResult.stdout.trim()).toBe("ok");
		expect(cliResult.stdout).toContain("Built ");
		expect(consumerCliResult.stdout).toContain("Built 1 route(s) into dist");
		expect(consumerManifest.assets.clientEntry).toMatch(/^assets\/.+\.js$/u);
		expect(consumerManifest.routes[0]?.server.route).toMatch(/^server\/.+\.js$/u);
		expect(consumerManifest.routes[0]?.browser.route).toMatch(/^assets\/.+\.js$/u);
		await expect(access(path.join(consumerAppDir, "dist", "index.js"))).rejects.toThrow(/ENOENT/u);
		await expect(access(path.join(consumerAppDir, "dist", "cli.js"))).rejects.toThrow(/ENOENT/u);
	});

	it("emits an island manifest entry for each discovered island module", async () => {
		const appDir = await mkdtemp(path.join(rootDir, ".tmp-phase16-islands-app-"));
		const outDir = await mkdtemp(path.join(rootDir, ".tmp-phase16-islands-dist-"));
		temporaryPaths.add(appDir);
		temporaryPaths.add(outDir);

		await writeRouteModule(
			appDir,
			"index.ts",
			`import { html, island } from "elemental";

export default function home() {
  return html\`${"${"}island({ id: "card", props: { id: 1 }, strategy: "visible" })}\`;
}
`,
		);
		await writeRouteModule(
			appDir,
			"islands/card.ts",
			`export function mount(host, props) {
  host.dataset.mounted = JSON.stringify(props);
}
`,
		);
		await writeRouteModule(
			appDir,
			"islands/charts/line.ts",
			`export function mount(host) {
  host.dataset.mounted = "line";
}
`,
		);

		const result = await buildProject({
			appDir,
			outDir,
			rootDir,
		});
		const manifest = JSON.parse(await readFile(result.manifestPath, "utf8")) as BuildManifest;

		expect(Object.keys(manifest.islands).sort()).toEqual(["card", "charts/line"]);
		expect(manifest.islands.card?.js).toMatch(/^assets\/.+\.js$/u);
		expect(manifest.islands["charts/line"]?.js).toMatch(/^assets\/.+\.js$/u);
		expect(manifest.islands.card?.source).toContain("islands/card.ts");
	});
});

function summarizeRoute(route: DiscoveredRoute) {
	return {
		directoryPath: route.directoryPath,
		errorBoundaries: route.errorBoundaries,
		filePath: route.filePath,
		layoutStylesheets: route.layoutStylesheets,
		layouts: route.layouts,
		parsedSegments: route.parsedSegments,
		pattern: route.pattern,
		segments: route.segments,
		serverErrorBoundaries: route.serverErrorBoundaries,
		serverFilePath: route.serverFilePath,
	};
}
