# Phase 3B: Automatic domain isolation

## Status and boundary

Automatic domain isolation is an experimental, opt-in Firefox feature. The global switch and every domain rule start disabled. A hostname rule is exact; adding `example.com` does not include its subdomains.

An enabled rule plus its currently granted site permissions is standing authorization to isolate eligible requests to that hostname. RabbitHole does not try to decide whether a click, address-bar entry, script, or redirect caused a request. Requests initiated by extension pages are excluded.

RabbitHole handles only HTTP(S) `GET` requests reported as `main_frame`, with `frameId` 0, `parentFrameId` -1, a valid tab, a non-private context, and a verified `firefox-default` cookie store. When a request supplies a cookie-store ID, it must also be `firefox-default`. A present `documentLifecycle` must be `active`; Firefox 161.0 did not include that property in the tested requests. Firefox's `speculative` resource type is not eligible and its tab/frame metadata is documented as unreliable.

The listener checks the enabled rule and exact HTTP plus HTTPS host permissions on every request. It confirms the default-store tab, rechecks rule, permission, and tab state immediately before navigation, and uses the existing serialized session manager to create a fresh RabbitHole-owned container. The original request remains blocked while this is done. RabbitHole returns a cancellation response whether the isolated open succeeds or fails; it never retries a failed destination in the ordinary tab. If isolated opening fails, the toolbar badge and URL-free popup/dashboard status give the user a recovery path.

If the extension cannot read the rule/global setting, confirm host permission, or look up the tab before eligibility is established, it does not intercept the request; Firefox may continue the navigation in the ordinary tab. RabbitHole cannot distinguish an enabled rule from a deliberately disabled one when its configuration read fails. This is an explicit coverage limitation, not a confirmed failure in the tested path.

## Permissions

The extension requires Firefox's `webRequest` and `webRequestBlocking` API permissions to observe and cancel requests; Firefox requests these at installation. The manifest declares broad optional HTTP and HTTPS patterns because users choose hostnames at runtime; RabbitHole requests access only for the exact hostname being enabled. Both `http://hostname/*` and `https://hostname/*` must be granted. Toggling a rule on calls `permissions.request()` directly from that user action. Denial leaves the rule off. Removing a rule also asks Firefox to remove its exact host permissions. Revocation disables the rule; re-granting access does not re-enable it automatically.

The added interception logic does not request `tabs`, content-script, private-browsing, or all-site runtime permissions. The active-listener filter uses HTTP(S) and `main_frame`, then verifies method, frame IDs, tab ID, privacy, cookie store, rule, and permission.

## Redirects and limitations

A redirect-generated request may be isolated when that request itself satisfies the same metadata, hostname, rule, and permission checks. RabbitHole does not identify or reconstruct every redirect chain. An earlier redirect hop can reach its server in the ordinary context before a later matching target is routed.

This feature does not claim coverage for cached pages, service-worker activity, same-document URL changes, speculative connections outside observable requests, requests without trustworthy tab/frame metadata, or browser paths that do not produce an eligible `webRequest` event. The event-page pending-request guard is in memory and is not durable across a background unload or crash. The synchronous listener is restored at module startup, but this phase did not exhaustively test restart or crash races. Competing extensions and permission revocation during every possible navigation race are also unverified.

Cookie separation does not remove browsing history, IP address, fingerprint, tagged-link, or account-based correlation. It does not promise anonymity or immunity from recommendations based on prior activity.

## Linux verification

On Linux with Firefox 161.0, a disposable profile and a loopback-only HTTP server were used with the compiled production background, automatic-isolation handler, and session manager. A test-only copy of the built extension used a bootstrap to seed an exact `127.0.0.1` rule, required host access for that loopback host, a known `firefox-default` cookie, and script/redirect test tabs. Production source was not modified for the harness. A test-only observer sent request metadata to the same loopback server; RabbitHole production code does not send or log those details.

Observed results:

- The ordinary control request to `127.0.0.1` arrived with `rabbithole_probe=ordinary`.
- A script in a normal `localhost` page navigated to the enabled `127.0.0.1` host. Its matching default-store request had a valid top-level tab/frame and the web-page origin. The loopback destination received one target request with no Cookie header. The isolated follow-up request used a RabbitHole-owned `firefox-container-*` store.
- A normal `localhost` page navigated to a 302 endpoint whose target was `127.0.0.1`. The target request had a valid default-store main-frame context and was canceled before transmission. The target reached the server once, with no Cookie header, in a RabbitHole-owned store. The unconfigured `localhost` source hop reached its server normally.
- A direct target tab created by the extension test bootstrap carried `originUrl: moz-extension://…` and remained in the default store with its ordinary cookie. This is an extension-origin request and was intentionally excluded; it is not evidence about a human address-bar navigation.

This browser test did not exercise the dashboard's native permission prompt, a human address-bar action, private windows, a generated speculative request, cached or service-worker navigation, or background restart/crash behavior. The code has focused automated tests for rule validation, eligibility, permission checks, cancellation, loop avoidance, failure without fallback, and the session manager's pre-navigation authorization check. Rule/permission/tab lookup failure before eligibility confirmation is also tested to remain unhandled and may allow an ordinary navigation. The Phase 3A manual isolation evidence remains applicable; the session manager remains the production opening path.

Windows is an official target, but this implementation was not run on Windows. Linux is the only platform tested in this phase.

## Manual acceptance in a disposable Firefox profile

Follow the **Phase 3B: automatic domain-isolation check** in the root README. It uses the production dashboard to add `127.0.0.1`, obtain the exact optional host permission, enable the rule, and check a known ordinary cookie against direct address-bar, script, and redirect target navigations. Close Firefox after the test so the temporary profile and add-on are discarded.

## Firefox API references

- [webRequest.onBeforeRequest](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/webRequest/onBeforeRequest)
- [webRequest.ResourceType](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/webRequest/ResourceType)
- [optional_host_permissions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/optional_host_permissions)
- [permissions.request()](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/permissions/request)
- [permissions](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/permissions)
- [Firefox Manifest V3 background behavior](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)
