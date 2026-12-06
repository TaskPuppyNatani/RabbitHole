# Phase 3A: Firefox domain-routing feasibility

## Decision

Phase 3B is conditionally advisable as a narrow, explicitly enabled Firefox experiment for direct top-level HTTP(S) GET navigations from ordinary, non-private tabs. The evidence supports testing request cancellation followed by opening the destination in a RabbitHole container. It does not support promising automatic isolation for every navigation path or claiming comprehensive protection.

Phase 3A adds no production interception code, host permissions, or request-related permissions.

## Firefox API contract

Firefox's webRequest.onBeforeRequest runs before request headers are available. A listener can cancel a request by using the blocking mode and returning a cancellation response; Firefox also accepts a Promise for that response. Blocking listeners require the webRequestBlocking permission. The request details expose the HTTP method, main-frame/frame information, private-window flag, and the source tab's cookieStoreId when it is in a contextual identity. Mozilla documents blocking HTTP handling before DNS resolution and speculative connection, but warns that the ordering may differ for other channel types and browser versions.

For Manifest V3, optional site access belongs in optional_host_permissions. The extension must request a listed permission from a user-action handler; users can later grant or revoke optional permissions, which the extension can observe. A listener needs webRequest access and host permission for the destinations it monitors. The existing RabbitHole container permissions remain relevant: creating a tab with a chosen cookieStoreId requires the cookies permission, and the target must be a verified RabbitHole-owned identity.

Firefox Manifest V3 uses non-persistent background scripts/event pages rather than background.service_worker. RabbitHole's existing background.page is compatible with this Firefox path; a Phase 3B implementation should not rely on service_worker as its only background entry. Event listeners are restored when the page is restarted, but in-memory state is not durable. Any routing listener should therefore be registered synchronously at module startup. A pending-navigation guard cannot be treated as durable across background unload or crash.

## Controlled Firefox experiment

A separate disposable Firefox profile was used with a temporary MV3 extension and a loopback HTTP server. An ordinary tab first set an account=ordinary cookie, then followed a top-level link. The experimental listener canceled the original request and opened the same URL in a generated Firefox container. The server observed one destination request with no Cookie header; the original tab remained in the default store and the destination tab was in container 6.

This demonstrates the request boundary for that one direct, non-cached loopback HTTP navigation. It does not test a real authenticated HTTPS site, cache or service-worker behavior, redirect chains, permission revocation during navigation, browser restart/crash races, or competing extensions. No experimental permission or listener was added to the production manifest or source.

## Eligible case and guardrails

The narrow case worth evaluating is a user-initiated top-level GET with a valid tab ID and main-frame identity, to a host for which the user has already granted permission, originating in Firefox's ordinary default container. Private windows, RabbitHole-owned sessions, named containers, tabs owned by other extensions, subframes, non-GET requests, extension pages, requests without trustworthy tab/frame context, and requests already being routed should be ignored.

The interceptor must cancel the ordinary request before it can reach the destination, then open the same sanitized destination with tabs.create({cookieStoreId}) in an owned RabbitHole identity and verify the returned store before navigation. It must not redirect the original request into an extension page or fall back to ordinary navigation if opening the isolated tab fails. A per-source-tab pending guard and an explicit RabbitHole-container exemption are required to prevent loops. Permission revocation must stop interception immediately. If cancellation succeeds but isolated opening fails, report a recoverable error while leaving the original request canceled.

## Unsupported or unproven cases

- **Redirects:** Not exercised. Redirect policy and the handling of a redirect to another domain need explicit tests; the experiment only demonstrated the first direct request.
- **Cache and service workers:** Not exercised. Do not assume every navigation produces an interceptable network request or that cached/service-worker paths have the same ordering.
- **Same-document navigation:** Fragment changes and history API navigation do not make a new top-level network request, so this interception design cannot route them.
- **Speculation and prefetch:** Request metadata can lack a reliable initiating tab/frame. Mozilla also warns not to rely on speculative-connection ordering outside the documented HTTP-channel case. These requests must not trigger persistent domain choices or be treated as proof that a later user navigation was isolated.
- **Background lifecycle:** A Firefox event page can unload and restart. Initialization must restore listeners and permission state; transient guards can be lost on crash, and this experiment did not test those races.
- **Other contexts and extensions:** There is no evidence here for rerouting private browsing, other named containers, tabs managed by other extensions, or concurrent interception by another extension. Keep those contexts out of scope.

## Recommended Phase 3B shape

If pursued, use a Firefox-only, explicit per-domain opt-in backed by narrow optional host permissions. Intercept only the eligible case above, use an owned container, cancel first, and fail closed with recoverable feedback if isolated opening cannot be confirmed. Test redirects, cache/service workers, event-page restart, permission revocation, loops, and failure cleanup in disposable profiles before widening eligibility. Keep the interface clear that the behavior is best-effort for eligible navigations and does not promise anonymity or universal recommendation isolation.

## Mozilla references

- [webRequest.onBeforeRequest](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/webRequest/onBeforeRequest)
- [optional_host_permissions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/optional_host_permissions)
- [permissions.request()](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/permissions/request)
- [Manifest V3 background behavior](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)
- [contextualIdentities](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/contextualIdentities)
- [tabs.create()](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/create)
