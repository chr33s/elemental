# Elemental Implementation Plan

## Objective

Build Elemental v0 as a runtime-SSR meta-framework for native Web Components, matching the behavior defined in `spec.md`.

The implementation should ship:

- a single runtime-SSR execution model,
- filesystem routing with nested layouts and dynamic segments,
- route/server/layout/error conventions exactly as specified,
- a browser runtime for client navigation and custom element registration,
- a build output containing shared runtime artifacts plus target-specific adapter entries, and
- enough tests and fixtures to prove the framework behaves as designed.

## Locked Scope

The following are explicitly in scope for v0:

- runtime SSR only,
- `index.ts` as the route render module,
- `index.server.ts` as the optional route server module,
- `layout.ts` and `layout.css` for nested layouts,
- `error.server.ts` for server-rendered errors,
- `error.ts` for browser-side recovery during client navigation,
- escaped-by-default HTML rendering with `html` and trusted opt-in through `safeHtml`,
- automatic client registration of named `HTMLElement` exports with `static tagName`,
- structured partial router payloads for client navigation, and
- a manifest describing route source paths, browser bundles, server bundles, and assets.

The following remain out of scope for v0:

- CSR mode,
- prerender mode,
- middleware or global request hooks,
- inferred custom element tag names,
- virtual DOM hydration or reconciliation,
- preserving already-rendered parent layouts during error recovery, and
- fine-grained per-component error boundaries.

## Confirmed Decisions From The Spec

- Router navigations should request a structured partial payload whose outlet is the fully composed subtree intended for `data-route-outlet`, plus head, status, and asset metadata.
- Non-layout CSS imports should resolve to raw CSS text on the server and `CSSStyleSheet` instances in the browser.
- `index.server.ts` default exports are a full-response escape hatch and must return `Response`.
- Error handling uses nearest-ancestor `error.server.ts` for server-side 404 and 500 rendering, and nearest-ancestor `error.ts` for client-side recovery.
- Error responses do not compose previously matched layouts; they render inside a minimal built-in shell.

## Implementation Stack

The implementation should use a concrete stack instead of leaving the toolchain abstract:

### Runtime

- Node.js 24 LTS as the documented server runtime baseline.
- Native Web APIs in Node where possible: `Request`, `Response`, `URL`, and streams.
- Native browser component model: `HTMLElement`, `customElements`, Shadow DOM, and `adoptedStyleSheets`.
- Navigation API and View Transitions API when available, with framework fallbacks when unavailable.

### Language And Modules

- TypeScript as the primary authoring language for framework code and userland route modules.
- ESM-only output for both the server and browser build products.
- Standard CSS files with split behavior: `layout.css` emitted as document assets and non-layout CSS compiled per-target.

### Compiler And Build

- `esbuild` as the primary bundler for server and browser graphs.
- `oxc` for AST-based validation and transforms where `esbuild` alone is too limited.
- Custom build plugins for route discovery, manifest generation, CSS handling, and server-boundary enforcement.
- AST-based stripping of named `HTMLElement` subclass exports from the server build for `index.ts` and `layout.ts`.

### Test Stack

- `vitest` for unit and integration tests.
- `playwright` for browser navigation, form, and recovery flows.

### Why This Stack

- `esbuild` keeps the build fast and simple while still supporting separate browser and server outputs.
- `oxc` gives the compiler layer a concrete way to implement reliable module-boundary validation and export stripping without relying on regex-like heuristics.
- `vitest` and `playwright` cover the two critical feedback loops: framework semantics and real browser behavior.

## Proposed Repository Layout

Use the root `src/` directory for framework code and keep spec fixtures under `spec/`.

```txt
src/
	cli/
		index.ts
	build/
		index.ts
		discover.ts
		manifest.ts
		plugins/
			css.ts
			server-boundary.ts
			strip-custom-elements.ts
	runtime/
		client/
			bootstrap.ts
			navigation.ts
			head.ts
			forms.ts
			register-elements.ts
		server/
			app.ts
			render-document.ts
			render-partial.ts
			errors.ts
			routing.ts
			assets.ts
		shared/
			html.ts
			routes.ts
			types.ts
			responses.ts
	index.ts

spec/
	fixtures/
		basic-app/
		nested-layouts/
		errors/
		actions/
```

This keeps the implementation split by responsibility:

- `build/` owns source discovery, bundling, manifest generation, and graph validation.
- `runtime/server/` owns request handling and SSR behavior.
- `runtime/client/` owns navigation, form enhancement, and browser-only recovery.
- `runtime/shared/` owns common data structures and the HTML helper.
- `spec/fixtures/` provides executable examples used in tests.

## Implementation Strategy

Use a single route graph and manifest pipeline that both the server runtime and client runtime consume. The same route metadata should drive:

- filesystem matching,
- layout and error boundary resolution,
- asset injection,
- client module preloading,
- server partial payload responses, and
- test fixture assertions.

This is the main guard against server/client behavior drift.

Use `esbuild` as the primary bundler and `oxc` for AST-level validation and transforms. That combination gives the build pipeline explicit support for dual server/browser graphs, CSS target-specific handling, hard `*.server.ts` boundary enforcement, and server-side stripping of named `HTMLElement` subclass exports.

## Phase 1: Bootstrap The Framework Skeleton

Deliverables:

- `package.json` with build, dev, start, test, and typecheck commands.
- TypeScript configuration for ESM output.
- Initial CLI entrypoint for `npx elemental`.
- `esbuild` and `oxc` bootstrap capable of separate server and browser builds.
- Test runner setup for unit and integration coverage.
- Browser test setup for navigation and form behavior.

Tasks:

- Pin Node.js 24 LTS as the runtime baseline and document it.
- Add TypeScript, `esbuild`, `oxc`, `vitest`, and `playwright`.
- Define the public package entrypoints for `elemental` imports.
- Add ambient CSS module typing for author apps.
- Create a minimal fixture app that can render a root route.

Acceptance criteria:

- Repository installs and typechecks cleanly.
- CLI can execute a no-op or stub build command.
- `esbuild` and `oxc` bootstrap can emit distinct stub server and browser outputs.
- Test harness can run at least one unit test and one end-to-end smoke test.

## Phase 2: Implement The Core HTML Runtime

Deliverables:

- `html` tagged template helper.
- `safeHtml` trusted wrapper.
- `HtmlResult` internal representation.
- Server render utilities for document and subtree output.

Tasks:

- Implement default escaping for interpolated string values.
- Support nested `html` results, primitive coercion, array flattening, and ignoring `null`, `undefined`, and `false`.
- Implement attribute-position auto-quoting.
- Ensure `safeHtml` only bypasses escaping through an explicit branded wrapper.
- Make the renderer usable for both full-document and partial-outlet payloads.

Acceptance criteria:

- Strings are HTML-escaped by default.
- Attribute interpolations are emitted with quotes.
- Arrays render in order without extra separators.
- Nested results preserve structure.
- Trusted HTML passes through only via `safeHtml`.

## Phase 3: Build Route Discovery And Validation

Deliverables:

- Filesystem scanner for app directories.
- Route pattern parser for static, dynamic, and catch-all segments.
- Ancestor resolution for layouts, `error.ts`, and `error.server.ts`.
- Validation layer that rejects invalid project shapes.

Tasks:

- Treat any directory containing `index.ts` as a route.
- Convert `[param]` to `:param` and `[...param]` to catch-all metadata.
- Compute route specificity ordering so static routes win over dynamic and catch-all routes.
- Resolve nearest ancestor layouts from root to leaf.
- Resolve nearest ancestor browser and server error boundaries from root to leaf for manifest generation.
- Validate that routes do not combine `index.server.ts` default export with `loader()` or `action()`.
- Validate custom element exports only on the browser side and validate `static tagName` shape where possible.

Acceptance criteria:

- `/`, nested routes, dynamic routes, and catch-all routes are discovered correctly.
- The route graph produces stable matching order.
- Layout and error ancestor chains are correct for every route.
- Invalid route module combinations fail the build with actionable errors.

## Phase 4: Build The Bundling Pipeline

Deliverables:

- Browser bundling for `index.ts`, `layout.ts`, and `error.ts`.
- Server bundling for SSR modules and server-only route modules.
- `oxc` transforms for graph isolation and named export stripping.
- CSS handling aligned with the spec.
- Import-boundary enforcement to protect server-only code.

Tasks:

- Bundle route and layout modules into browser chunks referenced by the manifest.
- Bundle SSR-capable modules for the server runtime.
- Exclude `.server.ts` modules from the browser graph entirely.
- Add a build error when browser-reachable code imports `index.server.ts` or `error.server.ts`.
- Strip named `HTMLElement` subclass exports from server bundles for `index.ts` and `layout.ts` while retaining their default exports.
- Exclude `error.ts` from the server bundle entirely. It is browser-only and requires no export stripping.
- Emit `layout.css` as global linkable assets.
- Resolve non-layout CSS imports to `CSSStyleSheet` in browser output and raw CSS text in server output.
- Produce a manifest that records route patterns, module paths, ancestor boundaries, and asset lists.

Acceptance criteria:

- Browser bundles never contain server-only modules.
- Server bundles can execute route and layout default exports safely.
- Layout CSS is emitted as an asset instead of an importable module.
- Manifest entries match the discovered route graph and emitted asset files.

## Phase 5: Implement The Server Runtime

Deliverables:

- Request router.
- Route server context creation.
- Full document SSR renderer.
- Partial router payload renderer.
- Action, loader, and full-response execution paths.

Tasks:

- Match incoming URLs using the generated route graph.
- Create `RouteServerContext` with `request`, `params`, and `url`.
- For non-GET mutations, route to `action()` when present.
- Require `action()` to return a `Response` in v0.
- Treat non-`Response` `action()` returns as contract errors and route them through the standard 500 error handling path.
- If `index.server.ts` has a default export, execute it first and return the `Response` directly.
- Otherwise execute `loader()` when present.
- If `loader()` returns a `Response`, bypass layout composition and return it directly. This is a distinct short-circuit path from the `index.server.ts` default-export escape hatch and must be handled separately.
- Execute route `head()` from `index.ts` during normal route rendering and compose the result into `LayoutProps.head`.
- Pass the composed `head` result through each `layout.ts` via `LayoutProps` so layouts can render `${props.head}` in the document `<head>`.
- Execute the default export from `index.ts`.
- Compose layouts from leaf to root using `outlet` and resolved head content.
- Inject route and layout assets into the response.
- Detect the `X-Elemental-Router: true` header and return the structured partial payload instead of a full document.

Acceptance criteria:

- Full document requests return SSR HTML with the correct layout nesting.
- Router payload requests return outlet, head, status, and asset metadata without a full shell.
- `loader()` and `action()` receive the documented context.
- `action()` returns are `Response`-only in v0.
- `loader()` returning a `Response` bypasses layout composition and returns it directly.
- Explicit `Response` returns from `index.server.ts` default exports bypass rendering exactly as specified.
- Route `head()` output is composed into `LayoutProps.head` and rendered in the document `<head>`.

## Phase 6: Implement Error Resolution And Recovery

Deliverables:

- Shared error-boundary resolution helpers.
- Server-side `error.server.ts` rendering path.
- Minimal built-in error document shell.
- Client-side `error.ts` rendering path.

Tasks:

- Resolve nearest ancestor `error.server.ts` for thrown server-side errors, and for unmatched routes start from the nearest existing ancestor directory implied by the URL before walking upward.
- Render `error.server.ts` output inside a framework-owned minimal document shell.
- Include `head()` output from `error.server.ts` when present.
- Return plain text `404 Not Found` or `500 Internal Server Error` when no server boundary exists.
- Log thrown server-side errors to stderr.
- Resolve nearest ancestor `error.ts` for client navigation and module loading failures.
- When a chosen `error.ts` exports `head()`, update `document.head` after the browser boundary renders.
- If no browser boundary exists, fall back to a full document navigation.
- If the chosen browser boundary throws, log and fall back to a full document navigation.

Acceptance criteria:

- Unmatched routes return 404 via nearest server boundary when present.
- Loader, action, route render, and layout render failures return 500 via nearest server boundary when present.
- Error responses do not execute `layout.ts`.
- Client-side navigation failures recover through nearest `error.ts` or escalate to full reload.

## Phase 7: Implement The Browser Runtime

Deliverables:

- Browser bootstrap entrypoint.
- Automatic custom element registration.
- Client router with navigation interception and DOM swapping.
- Head manager.
- Form enhancement layer.

Tasks:

- Load route, layout, and nearest-applicable `error.ts` browser modules for the active route.
- Register named exports that are `HTMLElement` subclasses with a valid `static tagName`.
- Skip registration when `customElements.get(tagName)` already exists.
- Intercept same-origin navigations.
- Use the Navigation API when available and fall back when not.
- Request partial payloads with `X-Elemental-Router: true`.
- Replace the `data-route-outlet` subtree using the returned composed subtree.
- Load new JS and CSS assets before swapping when required.
- Update `document.head` from the returned head payload.
- Preserve redirects, history, and status-aware behavior.
- Intercept qualifying form submissions and route them through the same navigation pipeline.
- Use the View Transitions API when available, with plain replacement fallback otherwise.

Acceptance criteria:

- Same-origin link navigations update only the route outlet.
- Required assets are loaded for the target route.
- Browser-side failures recover through `error.ts` as specified.
- Forms still work without JavaScript and are enhanced when the router is active.

## Phase 8: Implement Styling And Asset Composition

Deliverables:

- Root-to-leaf layout CSS injection.
- Route and layout JS asset tracking.
- Scoped CSS SSR support for Shadow DOM use cases.

Tasks:

- Include all ancestor `layout.css` assets in root-to-leaf order.
- Include route-specific CSS and JS assets in the manifest.
- For scoped CSS SSR, resolve non-layout CSS imports to raw text on the server and emit them as inline `<style>` tags within Declarative Shadow DOM templates or in the document head during SSR. This prevents FOUC without requiring the browser to fetch a stylesheet before first paint.
- In the browser bundle, resolve non-layout CSS imports to `CSSStyleSheet` instances for use with `adoptedStyleSheets`.
- Avoid duplicate asset injection when a navigation revisits already-loaded modules.
- Keep asset resolution identical between full-document responses and router partial payloads.

Acceptance criteria:

- Layout CSS is loaded in a deterministic order.
- Scoped CSS is emitted as inline `<style>` tags during SSR and as `CSSStyleSheet` instances in the browser.
- Client navigations only load missing assets.

## Phase 9: Testing Matrix

Unit tests:

- HTML escaping, attribute quoting, and `safeHtml` behavior.
- Route parsing and specificity sorting.
- Ancestor layout and error boundary resolution.
- Manifest generation.
- Custom element detection and registration skipping.

Integration tests:

- Full document rendering with nested layouts.
- Dynamic route params and catch-all params.
- `loader()` data flow into `index.ts`.
- `action()` behavior for mutations, including the v0 `Response`-only contract.
- `index.server.ts` default export bypass behavior.
- `loader()` returning a `Response` bypasses layout composition.
- `action()` returning a `Response` bypasses layout composition.
- Error rendering for 404 and 500 cases.
- Unmatched-route `error.server.ts` resolution starts from the nearest existing ancestor directory.
- `error.server.ts` render failures fall back to plain-text 500 responses.
- CSS handling in server and browser builds.

Browser end-to-end tests:

- Same-origin navigation swaps only `data-route-outlet`.
- Head updates during client transitions.
- Route-level asset loading.
- Progressive enhancement for forms.
- Browser-side error boundary recovery.
- `error.ts` `head()` output updates `document.head` during client-side recovery.
- Full reload fallback when no boundary exists.

Security tests:

- `.server.ts` imports into browser-reachable modules fail the build.
- Server-only modules never appear in emitted browser bundles.

- Named `HTMLElement` exports do not leak into server runtime execution paths.

## Phase 10: Documentation And Example App

Deliverables:

- Expanded `readme.md` with installation, commands, and authoring conventions.
- One runnable example app covering the core conventions.
- A spec-to-implementation checklist for release readiness.

Tasks:

- Document route, layout, and error file conventions.
- Document the HTML helper and CSS behavior.
- Document the router header and partial payload semantics.
- Include an example using nested layouts, dynamic params, route data, a form action, and client-side navigation.
- Add a release checklist that maps implemented features back to the spec.

Acceptance criteria:

- A new user can create a small app from the README without reading the full spec first.
- The example app exercises the major framework features.
- Release readiness can be evaluated with a single checklist.

## Phase 11: Gaps

Deliverables:

- Correct package entrypoints for the published library and CLI.
- A resolved contract for non-`Response` `action()` returns, or an explicit scope reduction that removes that path from v0.
- Release-readiness verification that exercises the package through its public entrypoints instead of only internal source paths.

Tasks:

- Fix the package export map so the `import` entry points at emitted JavaScript instead of a non-existent TypeScript artifact.
- Fix the package `bin` entry so `npx elemental` resolves to the real CLI entrypoint.
- Add a verification step that confirms `import "elemental"` works after build output is generated.
- Add a verification step that confirms the declared CLI entrypoint can execute a build command.
- Finalize the v0 `action()` contract as `Response`-only and keep runtime, README, plan, and spec language aligned.
- Update tests or release checks so unresolved package metadata or CLI wiring regressions fail before release.

Acceptance criteria:

- `import "elemental"` resolves through the package export map after a build without referencing missing files.
- `npx elemental build` resolves through the package `bin` entry and executes successfully.
- The release checklist no longer contains open-ended completion blockers for v0.
- The plan, runtime behavior, README, and spec agree on the v0 `Response`-only `action()` contract.

## Phase 12: Developer Reloading

Deliverables:

- `elemental dev` command for local development.
- Watch-mode rebuild pipeline for browser assets, server output, and manifest updates.
- Browser reload channel using WebSocket or SSE for development notifications.
- Full-page live reload path for updates that cannot be applied safely in place.
- CSS-only hot swap for emitted stylesheet assets when the change can be handled without a full reload.
- Framework-aware JavaScript HMR for browser route, layout, and error modules, with explicit fallback to live reload when an update crosses an unsafe boundary.
- Coordinated server-module restart and invalidation behavior for `index.server.ts`, manifest changes, and other SSR-affecting updates.

Tasks:

- Add an `elemental dev` entrypoint that wraps the existing `esbuild` pipeline in watch mode instead of treating development as manual rebuilds.
- Keep the development flow centered on the existing `dist/server.js`, `dist/assets/*`, and `dist/manifest.json` outputs so dev mode exercises the same artifacts as production builds.
- Add a small development transport layer that notifies connected browsers when a rebuild finishes.
- Implement full-page live reload as the fallback response when a change cannot be handled safely through CSS or JavaScript hot updates.
- Restart or refresh the running server process when server output changes, and only notify the browser after the new build artifacts are ready.
- Detect CSS-only changes, especially `layout.css` and other emitted stylesheet assets, and replace the affected stylesheet references in the browser without forcing a full page reload.
- Define HMR invalidation boundaries for `index.ts`, `layout.ts`, `error.ts`, shared browser runtime modules, and route-adjacent dependencies so the framework can decide between in-place update, subtree rerender, or full reload.
- Implement client-side HMR handlers for route, layout, and browser error modules so browser updates can be accepted without tearing down the entire page when the update remains inside a safe boundary.
- Define how route-module and layout-module hot updates affect SSR-driven head content, `data-route-outlet`, and any active custom element registrations.
- Treat `index.server.ts`, route manifest changes, route discovery changes, and other server-side contract changes as restart-plus-notify events that may still require browser reload instead of in-place HMR.
- Preserve browser state across safe JavaScript hot updates where possible, and fall back to route-subtree rerender or full reload when the framework cannot preserve correctness.
- Document the staged rollout inside the phase: live reload first, CSS hot reload second, JavaScript HMR third, while keeping all three inside the phase scope.
- Add end-to-end coverage for dev-mode rebuild notifications, full-page reload fallback, CSS-only hot swap on stylesheet edits, and safe JavaScript HMR behavior for route or layout module changes.

Acceptance criteria:

- `elemental dev` rebuilds the app automatically after file changes without requiring manual restart steps.
- Browser sessions reload automatically after rebuilds when a change falls outside the supported CSS or JavaScript HMR boundaries.
- Stylesheet-only edits update in the browser without a full-page reload when the affected asset can be swapped safely.
- Supported JavaScript changes in route, layout, and browser error modules update in place during development without a full-page reload.
- Server-contract changes, route graph changes, and unsafe JavaScript updates fall back to restart plus full-page reload instead of leaving the app in a stale or inconsistent state.
- The development workflow uses the same route graph, manifest generation, and output structure as the production build pipeline.
- The README and plan explicitly describe live reload, CSS hot reload, and JavaScript HMR as in-scope parts of `elemental dev`, including the fallback rules that protect correctness.

## Phase 13: Universal Deployment Targets

Deliverables:

- Host-agnostic server runtime core shared by all production deployment targets.
- Node production target using `srvx` while preserving the existing `dist/server.js` baseline output.
- Cloudflare Workers production target using Wrangler with generated Worker entrypoint and asset bindings.
- Shared server-module resolution strategy that supports filesystem-backed Node execution and Worker-safe bundled or registry-backed execution.
- Target-aware build, validation, and smoke coverage for both deployment targets.

Tasks:

- Split the server runtime into a host-agnostic `Request` -> `Response` core plus thin host adapters for Node and Workers so the SSR pipeline, router payload rendering, and error handling remain shared.
- Introduce explicit server runtime interfaces for asset access, server-module resolution, logging, and host capabilities instead of coupling the runtime directly to `node:http`, filesystem reads, and path-based dynamic imports.
- Preserve the current Node.js production contract by continuing to emit `dist/server.js`, but route that output through a `srvx`-based adapter instead of a hand-rolled production listener.
- Add a Worker build target that emits `dist/worker.js` and any generated registry artifacts while continuing to emit browser assets into `dist/assets/*`.
- Replace manifest server references that currently assume output file paths with logical server-module identifiers so Node and Worker targets can resolve the same route graph through different runtime adapters.
- Generate a server-module registry that maps logical module identifiers to emitted server files for Node and to bundled or statically imported modules for the Worker target.
- Keep one route graph and manifest pipeline for both targets so route matching, layout ancestry, error boundary resolution, head composition, and browser asset metadata remain identical.
- Add a Node adapter that serves generated assets and resolves server modules from the filesystem while delegating incoming requests through the shared runtime core.
- Add a Worker adapter that handles application requests through the shared runtime core and delegates hashed asset requests to `env.ASSETS.fetch(request)`.
- Remove Worker-path filesystem reads for manifest and asset lookup by bundling required runtime metadata into the generated Worker entry or adjacent generated registry modules.
- Configure Wrangler custom builds so `wrangler dev` and `wrangler deploy` run the Elemental build before Wrangler bundles the generated Worker entry.
- Define a Wrangler configuration strategy that points `assets.directory` at generated output, binds `ASSETS`, and uses Worker-first routing for SSR requests with static asset fallback for browser files.
- Add target-aware build options so the CLI can emit `node` or `worker` outputs explicitly, and emit both deployment targets when no explicit target is supplied, without duplicating route discovery or browser asset generation.
- Add validation that fails Worker-reachable server code when it relies on unsupported Node-only APIs, while still allowing the Node target to use its broader runtime surface when explicitly targeted.
- Add parity coverage for Node and Worker targets across full-document SSR, partial router payloads, action handling, loader short-circuits, redirects, nearest server error boundaries, and generated asset delivery.
- Add packaging smoke checks that confirm the Node target starts under `srvx` and the Worker target packages and runs under `wrangler dev` and dry-run deployment.
- Keep deployment wrapper fixtures under `spec/fixtures/` so Node and Worker packaging can target the same canonical app without maintaining duplicate example sources.

Acceptance criteria:

- `elemental build` can emit both `dist/server.js` for the Node target and `dist/worker.js` for the Worker target from the same discovered route graph, while `--target node` and `--target worker` remain available for explicit single-target builds.
- The Node target can execute through `srvx` without changing route, loader, action, layout, head, or error-boundary semantics from the current baseline.
- `wrangler dev` can run the Worker target against generated `dist` artifacts after the configured custom build completes.
- Full document SSR, partial router payloads, action handling, loader short-circuits, redirects, and server error boundary resolution behave the same across the Node and Worker targets for shared app code.
- Worker requests do not rely on runtime filesystem reads or path-based dynamic imports for manifest or server module resolution.
- Generated hashed assets are served correctly in both deployment targets and remain referenced consistently by the shared manifest and router payloads.
- Target-specific validation catches unsupported Worker runtime patterns before deployment instead of deferring failures to production.
- Node startup through `srvx` and Worker packaging through Wrangler can both be validated in automated smoke coverage.
- `spec/fixtures/` includes thin deployment wrappers for `srvx` and Wrangler around the canonical app fixture instead of separate duplicated examples.

References:

- https://github.com/h3js/srvx
- https://github.com/cloudflare/workers-sdk/tree/main/packages/wrangler
- https://developers.cloudflare.com/workers/wrangler/bundling/
- https://developers.cloudflare.com/workers/wrangler/custom-builds/
- https://developers.cloudflare.com/workers/static-assets/

## Phase 14: Security Review

Deliverables:

- Documented trust model for HTML values through server rendering, partial payloads, head updates, and client navigation.
- Lint-time guardrails against unsafe `safeHtml()` usage in route-facing modules.
- Host header validation and canonical origin configuration for production Node deployments.
- Hardened manifest-driven dynamic imports constrained to the built server tree.
- Minimized runtime `/manifest.json` endpoint that omits server module paths and source metadata.
- Secure default headers on all framework-emitted responses.
- Dev proxy hop-by-hop header stripping.

Tasks:

- Document `safeHtml()` as a security-sensitive escape hatch in public docs and inline API docs.
- Add regression tests for malicious payloads in route outlet rendering and managed head updates.
- Add a custom Oxlint JS plugin rule `elemental/no-unsafe-safe-html` that flags direct `safeHtml()` in route, layout, and error boundary modules with reviewed inline suppression.
- Add `ELEMENTAL_CANONICAL_ORIGIN` and `ELEMENTAL_ALLOWED_HOSTS` configuration to the Node runtime.
- Validate host headers before constructing request URLs from inbound headers.
- Constrain manifest-driven dynamic imports to `dist/server/` using path validation that rejects escapes.
- Serve a `PublicBuildManifest` from the runtime `/manifest.json` endpoint instead of the full internal manifest.
- Cache the pre-serialized public manifest JSON at handler creation time.
- Add `X-Content-Type-Options: nosniff` to all asset, HTML, JSON, and error responses.
- Add `Referrer-Policy: strict-origin-when-cross-origin` to HTML document responses.
- Strip hop-by-hop headers (`connection`, `keep-alive`, `proxy-authorization`, `transfer-encoding`, `upgrade`, etc.) in the dev proxy before forwarding to the child server.

Acceptance criteria:

- Strings are HTML-escaped by default and `safeHtml()` is the only trusted bypass, documented as security-sensitive.
- The Oxlint rule fails linting for direct `safeHtml()` calls in route modules unless explicitly suppressed.
- Production Node deployments can use canonical origin and allowed host validation instead of trusting raw `Host` headers.
- Dynamic imports fail closed when the module path resolves outside the server output tree.
- The runtime `/manifest.json` endpoint exposes no server module paths or source file metadata.
- All framework-emitted responses include `nosniff` and HTML documents include `referrer-policy`.
- The dev proxy does not forward hop-by-hop headers to the child server.

### Findings Not Requiring Code Changes

| #   | Area                                     | Severity | Detail                                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ---------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | XSS sinks                                | Info     | `renderRouteOutlet` (`innerHTML`) and `renderManagedHead` (`createContextualFragment`) are the two client-side privileged sinks. Both receive strings produced exclusively by the server's `html` tagged template, which auto-escapes by default. The chain is sound as long as `safeHtml()` usage is restricted — the existing oxlint rule already flags direct `safeHtml` in route/error-boundary modules. |
| 2   | `replaceEntireDocument`                  | Low      | Uses `document.write()` for full-page fallback navigations. This is equivalent in trust to `location.assign()` since the fetch is always same-origin. No action needed.                                                                                                                                                                                                                                      |
| 3   | Server module resolver                   | Info     | `resolveServerModulePath` rejects absolute paths, URI schemes, and paths that resolve outside `server/`. Worker resolver uses a pre-built module map. Both are sound.                                                                                                                                                                                                                                        |
| 4   | Public manifest exposure                 | Low      | `/manifest.json` is served unconditionally and reveals all route patterns, asset paths, and error-boundary layout. Consider adding `Cache-Control: private` or gating behind an auth check in sensitive deployments, but this is standard for SSR frameworks.                                                                                                                                                |
| 5   | No SRI on client assets                  | Info     | `<script>` and `<link>` tags emitted by `renderDocument` / `createManagedHead` lack `integrity` attributes. Adding SRI for hashed assets would protect against CDN/hosting tampering. Non-blocking.                                                                                                                                                                                                          |
| 6   | Build artifact trust                     | Info     | The manifest is embedded inline in generated virtual entry files via `JSON.stringify`. This is standard — the build output directory is an implicit trust boundary. No action needed unless the project adds a remote asset fetching layer.                                                                                                                                                                  |
| 7   | Dev SSE no auth                          | Low      | `/__elemental/dev/events` has no authentication, but with the dev proxy bound to localhost-only, the exposure surface is limited to local processes.                                                                                                                                                                                                                                                         |
| 8   | Production `startServer` binds `0.0.0.0` | Info     | Unlike the dev server, the production `startServer` binds to all interfaces by default. This is expected for production, but the `allowedHosts` / `ELEMENTAL_ALLOWED_HOSTS` mechanism is available to restrict it.                                                                                                                                                                                           |

## Phase 15: Declarative Shadow DOM

Deliverables:

- First-class documented Declarative Shadow DOM (DSD) authoring pattern for route and layout output.
- Public `declarativeShadowDom(...)` helper for ergonomic and safe DSD template emission.
- Browser custom-element upgrade guidance that reuses existing declarative shadow roots.
- DSD-aware client router insertion for partial payload navigations.
- Coverage for SSR-first shadow rendering, scoped style behavior, and navigation/recovery integration.

Tasks:

- Document DSD as the preferred SSR pattern for custom element hosts when initial shadow markup should be visible before client upgrade.
- Add docs examples for rendering `<template shadowrootmode="open">` with server CSS text and slot content.
- Ensure custom elements in framework docs and fixtures use `this.shadowRoot ?? this.attachShadow({ mode: "open" })` so upgrades reuse server-provided roots.
- Add a public `declarativeShadowDom(...)` helper that can compose `<template shadowrootmode="open">`, optional inline `<style>`, and escaped-by-default HTML content.
- Keep the helper render-time only, using the existing `html`/`safeHtml` trust model without introducing post-render DOM mutation semantics.
- Verify server CSS imports (raw text) remain directly usable inside declarative shadow `<style>` tags while browser CSS imports continue to resolve to `CSSStyleSheet`.
- Parse DSD-bearing router payloads through native DSD-aware fragment parsing during client navigations instead of `innerHTML`.
- Fall back to full document navigation when a client navigation receives DSD markup in a browser that cannot parse DSD during fragment insertion.
- Add integration tests for DSD-first first paint, including route transitions that preserve expected shadow-root behavior after module registration.
- Add regression tests that confirm no duplicate shadow root creation occurs during browser upgrade when declarative roots already exist.
- Add compatibility notes and fallback guidance for environments without DSD support, including explicit progressive-enhancement expectations.
- Treat deferred island activation as a follow-on capability: document the author-level pattern (visibility/idle/interaction-triggered activation) without introducing framework-managed island manifests in this phase.

Acceptance criteria:

- Elemental docs include a complete DSD authoring flow for route and layout output using existing SSR helpers.
- `declarativeShadowDom(...)` is part of the public `elemental` API and returns an escaped-by-default `HtmlResult`.
- SSR can emit visible shadow DOM content and scoped styles before client-side custom element registration.
- Partial router payloads containing DSD templates materialize real shadow roots in browsers with native fragment DSD parsing support.
- Browsers without native fragment DSD parsing support fall back to full document navigation for DSD-bearing partial payloads.
- Browser upgrades reuse existing declarative shadow roots and do not call `attachShadow()` when `shadowRoot` is already present.
- Scoped styling behavior remains consistent with current target split: server emits inline CSS text and browser uses `CSSStyleSheet` for upgraded behavior.
- Router navigation and error recovery flows continue to function with DSD-authored custom element hosts.
- The phase introduces no new server/client manifest divergence and no new dynamic import surfaces beyond current trust boundaries.
- Deferred activation is documented as an opt-in authoring pattern, with framework-managed island scheduling tracked as a follow-on phase.

## Phase 16: Deferred Activation

Deliverables:

- Documented author-level deferred activation pattern for auto-registered custom elements (visibility, idle, interaction, eager).
- Public `deferActivation(...)` helper or base class to standardize activation lifecycles across route and layout custom elements.
- Guidance for pairing deferred activation with Declarative Shadow DOM so SSR markup remains visible before client modules execute.
- Framework-managed island manifest that maps logical island identifiers to per-island browser entry modules and required CSS assets.
- Server-side island marker emission helper that writes the island identifier, selected activation strategy, and serialized configuration into the SSR output.
- Client-side island activation scheduler that reads island markers, resolves modules through the island manifest, and triggers activation per strategy.
- Coverage for activation strategies, idempotent activation, manifest resolution, and interaction with client navigation lifecycles.

Tasks:

- Document `data-activate` attribute conventions for custom elements: `eager` (default), `visible`, `idle`, and `interaction`.
- Add a public helper or mixin/base class that encapsulates the activation gate, ensures activation runs at most once, and exposes an `activate()` lifecycle hook.
- Provide canonical examples that combine DSD-rendered host content with deferred activation, demonstrating immediate first paint plus delayed interactivity.
- Document the recommended pattern for lazy `import()` of heavy client logic from inside `activate()`, including handling import failures without breaking SSR markup.
- Ensure deferred activation cooperates with client navigation: elements removed before activation must cancel pending observers/idle callbacks; re-inserted elements must re-arm activation.
- Confirm that author-level deferred activation does not interfere with the existing route script loading model (route JS still loads at navigation time; deferral is internal to the element).
- Document expected fallback behavior in environments without `IntersectionObserver` or `requestIdleCallback`, defaulting to eager activation.
- Extend route discovery and the build pipeline to detect island entry modules (for example via an `island.ts` convention or explicit registration API) and emit per-island browser bundles plus their CSS dependencies.
- Add an island manifest section to the existing `manifest.json` output that maps each island identifier to its browser module URL, CSS asset URLs, and supported activation strategies, while preserving a single manifest pipeline shared with route data.
- Add a server render helper (for example `island({ id, props, strategy })`) that emits a deterministic `data-elemental-island-*` marker block and an inert `<template data-elemental-island-props>` payload for serialized configuration.
- Add a small client-side island runtime that scans for island markers on initial load and after each client navigation, resolves modules through the island manifest, and invokes per-island `mount(host, props)` exports under the chosen strategy.
- Reuse the existing asset deduplication path so islands shared across routes do not produce duplicate `<script>` or `<link>` injections during navigation.
- Constrain island module resolution to manifest-listed entries to preserve the existing dynamic import trust boundary.
- Add unit tests for the activation helper covering each strategy, idempotency, cancellation on disconnect, and re-arm on reconnect.
- Add unit tests for island manifest generation, marker emission, and client-side island module resolution, including rejection of unlisted module identifiers.
- Add integration tests demonstrating that DSD content remains interactive-free until activation occurs and becomes interactive afterward.
- Add integration tests for framework-managed islands across full document SSR, partial router payload navigation, and back/forward navigation.
- Add regression tests confirming that activation strategies do not double-register listeners, duplicate shadow root construction, or double-mount islands when navigating between routes that share the same island.

Acceptance criteria:

- Elemental docs include a complete deferred activation authoring flow that works with the existing custom element auto-registration model.
- The public activation helper (or base class) is part of the `elemental` API and is usable from any auto-registered custom element.
- Custom elements can opt into `visible`, `idle`, `interaction`, or `eager` activation at the author level without depending on the framework island runtime.
- Activation runs exactly once per connected lifetime and is correctly torn down on disconnect.
- Deferred activation composes cleanly with Declarative Shadow DOM: SSR shadow content is visible immediately, and `activate()` runs only when the chosen strategy fires.
- The build emits an island manifest entry for every discovered island module, including its browser bundle URL and required CSS assets, derived from the same route graph and manifest pipeline as routes.
- Server output for routes that use islands contains deterministic island markers and serialized props that the client island runtime can resolve without additional network metadata calls.
- The client island runtime loads island modules only when their activation strategy fires, mounts them against the SSR-rendered host, and rejects module identifiers that are not present in the island manifest.
- Full document SSR, partial router payload navigation, and back/forward navigation all activate islands consistently without duplicate mounts or duplicate asset injection.
- Lazy `import()` inside `activate()` (author-level deferral) and framework-managed island module loading both work without bypassing the existing manifest-driven trust boundary.

## Phase 17: Out-of-Order Streaming

Deliverables:

- Public `deferred(promise, { fallback, error })` helper that composes through `html`, arrays, and layouts.
- Out-of-order document streaming that flushes the shell immediately and appends resolved regions before `</body>` in completion order.
- In-place resolution of deferred content for router payloads.
- Streaming-safe dev proxy injection.

Tasks:

- Carry deferred parts on `HtmlResult` under a global symbol so they survive across separately bundled copies of the runtime.
- Reject deferred content in tag, attribute, raw-text, Declarative Shadow DOM, and `head()` positions with explicit errors.
- Settle deferred promises eagerly so rejections are never unhandled, even when only rendered synchronously.
- Swap streamed `<template>` content in with a parser-time custom element, preserving declarative shadow roots in streamed content.
- Report unhandled deferred rejections through `reportError` and leave the fallback in place.
- Keep string bodies for documents without deferred content.

Acceptance criteria:

- Shell and fallbacks are delivered before the slowest deferred promise settles, and regions arrive in completion order.
- Streamed content replaces its placeholder with no leftover wrapper, template, or trigger elements, and its custom elements upgrade.
- Client navigation to a streaming route renders the fully resolved outlet.
- Unit coverage for composition, context validation, error handling, nested deferral, and stream ordering; e2e coverage for document streaming and client navigation.

Follow-ups:

- Nonce support for the inline swap script under strict CSP.
- Async bootstrap so the shell becomes interactive before the slowest region arrives (islands in late chunks would then need activation on fill).
- Optional per-region timeouts.

## Cross-Cutting Rules

These rules should be enforced throughout the implementation:

- Keep one source of truth for route graph and manifest data.
- Keep server-only boundaries filesystem-based rather than heuristic-based whenever possible.
- Reuse the same render pipeline for full document output and router partial output so layout, head, and asset behavior stay consistent.
- Prefer explicit validation errors during build over silent runtime fallbacks.
- Keep error fallback behavior simple and deterministic.

## Primary Risks And Mitigations

Risk: server/client bundle drift causes different route or asset resolution.

Mitigation: derive both runtimes from the same discovered route graph and emitted manifest.

Risk: stripping `HTMLElement` exports from server bundles is brittle.

Mitigation: implement this as an AST-based transform with fixture coverage for edge cases.

Risk: CSS behavior diverges between server SSR and browser upgrade paths.

Mitigation: test the same fixture route in full SSR, client navigation, and custom element upgrade scenarios.

Risk: error handling duplicates logic across server and browser flows.

Mitigation: centralize ancestor-boundary resolution and keep environment-specific rendering adapters thin.

## Definition Of Done

Elemental v0 is ready when all of the following are true:

- every feature defined in `spec.md` has an implementation path and test coverage,
- `npx elemental` can build a fixture app into `dist/server.js`, `dist/assets/*`, and `dist/manifest.json`,
- full document requests, partial router payloads, and progressive form submissions all work against the same route graph,
- route, layout, error, and CSS conventions behave exactly as documented, and
- the example app demonstrates runtime SSR, nested layouts, client navigation, route data loading, mutations, and error recovery.
