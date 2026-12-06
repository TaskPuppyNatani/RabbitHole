# RabbitHole

*Curiosity is not consent to personalization.*

RabbitHole is a Firefox extension prototype targeting Linux and Windows. Linux was used for this phase's browser experiment; Windows compatibility remains unverified. Right-click a link and choose **Open in RabbitHole**, or use the toolbar popup to open a URL, submit a search through DuckDuckGo, or reopen the current page in a fresh container. The session dashboard remains open in a regular tab while you manage sessions. Each open request creates an independent Firefox container.

## Build and check

Use Firefox 142 or later and Node.js 22.12+ on the 22.x line, or Node.js 24+.

```sh
npm ci
npm test
npm run typecheck
npm run build
NO_UPDATE_NOTIFIER=1 npm run lint
```

The extension to load is in `dist/`. For development, run `npm run dev -- --firefox=/usr/bin/firefox` after building. With no profile option, `web-ext` creates a temporary profile. Use the GUI steps below to test an explicitly disposable profile.

## Manual Firefox check

1. Launch a separate Firefox instance using a fresh profile.

   ```sh
   rabbithole_profile=$(mktemp -d /tmp/rabbithole-firefox.XXXXXX)
   firefox --no-remote --profile "$rabbithole_profile" 'about:debugging#/runtime/this-firefox'
   ```

2. In **This Firefox**, select **Load Temporary Add-on…** and open `dist/manifest.json`. Use the Firefox **Extensions** toolbar menu to open RabbitHole. Use **Pin to Toolbar** if you want direct access. Confirm the popup shows zero active isolated sessions. In **Settings → General → Tabs**, enable **Container Tabs** if it is off.
3. In a second terminal, create and serve this controlled page. The server binds only to your laptop. Use another port if 8765 is occupied.

   ```sh
   rabbithole_fixture=$(mktemp -d /tmp/rabbithole-fixture.XXXXXX)
   cat > "$rabbithole_fixture/index.html" <<'EOF'
   <!doctype html>
   <meta charset="utf-8">
   <title>RabbitHole isolation check</title>
   <button id="seed">Set test cookie in this tab</button>
   <p>Cookie in this tab <output id="cookie"></output></p>
   <a href="/?v=42&amp;t=12&amp;utm_source=test&amp;gclid=test#marker">Test destination</a>
   <a href="/?child=1" target="_blank">Open child tab</a>
   <script>
     const cookie = document.querySelector('#cookie');
     const show = () => { cookie.textContent = document.cookie || '(empty)'; };
     show();
     document.querySelector('#seed').addEventListener('click', () => {
       document.cookie = 'rabbithole_test=present; Path=/';
       show();
     });
   </script>
   EOF
   python3 -m http.server 8765 --bind 127.0.0.1 --directory "$rabbithole_fixture"
   ```

4. In the disposable browser, visit `http://127.0.0.1:8765/` in an ordinary tab and click **Set test cookie in this tab**. Right-click **Test destination** and choose **Open in RabbitHole**. Verify the new tab has a RabbitHole container label and displays an empty cookie. Check that its address ends in `/?v=42&t=12#marker`.
5. In the isolated tab, set the test cookie and click **Open child tab**. Confirm the child shows the same container label and cookie. Open RabbitHole several times, closing it between opens, and confirm the full popup appears on every open. The **Open in** selector should default to **New isolated session**. Enter **AI Research** as the optional session name, open http://127.0.0.1:8765/?name=first, and confirm the session appears with that label. In the first **AI Research** tab, set the test cookie. Open the popup again, choose **AI Research**, and open http://127.0.0.1:8765/?name=second. Confirm the second tab has the same RabbitHole container label and test cookie. Then create a second new session and confirm it has a different label and an empty cookie.
6. Open a page in an ordinary tab that you have not previously visited. Open RabbitHole and choose **Open current page in RabbitHole**. Confirm the ordinary tab stays open and the isolated tab gets its own fresh container. The popup and dashboard explain that reopening a page cannot undo earlier tracking.
7. To test clipboard input, copy `http://127.0.0.1:8765/?clipboard=1` using the operating system clipboard. Click **Paste** in RabbitHole, verify the text appears, and submit. Clipboard access happens when you press this button.
8. Submit a query such as `rabbit habitats`. Confirm RabbitHole opens DuckDuckGo in a fresh container only after you submit. No suggestions or query history should appear.
9. Open the **session dashboard** from the popup. It remains open in a regular tab. Verify it lists custom session names and tab counts, and its **Focus tab** controls select existing tabs. Confirm closing one session shows a confirmation and removes only that session. Confirm **Close all** prompts before closing the remaining RabbitHole sessions. The dashboard count should return to zero. Confirm the ordinary tab still displays its original cookie and your unrelated containers remain listed.
10. Paste `file:///tmp/test` into the popup and submit. Verify an error appears and no tab opens. Close the disposable instance and stop the fixture server with Ctrl+C. Firefox removes a temporary add-on at browser exit. You can discard the two temporary directories after testing.

## Phase 3B: automatic domain-isolation check

Automatic isolation is experimental and disabled by default. Add an exact hostname to the dashboard, enable its rule, approve Firefox's HTTP and HTTPS site-access request, then enable the global switch. RabbitHole may isolate an eligible top-level GET to that hostname whether a normal web page started it through a link, address-bar entry, script, or redirect. The hostname permission is standing authorization for those eligible navigations; RabbitHole does not infer a user gesture.

Use a fresh disposable Firefox profile and a server bound only to loopback. The fixture logs each request path and Cookie header, sets a known cookie only for `127.0.0.1`, provides a script navigation from `localhost`, and redirects from `localhost` to `127.0.0.1`:

In one terminal, build RabbitHole and launch it with `web-ext`; without a profile argument, `web-ext` creates a temporary profile. Keep Firefox open while the fixture is running:

```sh
npm run build
npm run dev -- --firefox=/usr/bin/firefox --start-url=about:blank --no-reload --no-input
```

In a second terminal, start the server:

```sh
cat > /tmp/rabbithole-phase3b-server.py <<'PY'
from http.server import BaseHTTPRequestHandler, HTTPServer
import json

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        print(json.dumps({"path": self.path, "host": self.headers.get("Host"),
                          "cookie": self.headers.get("Cookie")}), flush=True)
        if self.path.startswith("/seed"):
            body = b'''<!doctype html><meta charset="utf-8"><title>Seed</title>
<p>The response sets an ordinary-context cookie for 127.0.0.1.</p>'''
            self.send_response(200)
            self.send_header("Set-Cookie", "rabbithole_probe=ordinary; Path=/; HttpOnly; SameSite=Lax")
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path.startswith("/script"):
            body = b'''<!doctype html><meta charset="utf-8"><title>Script test</title>
<script>setTimeout(() => location.assign("http://127.0.0.1:8765/target?case=script"), 5000);</script>
<p>Waiting five seconds before a script navigation to the selected hostname.</p>'''
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif self.path.startswith("/redirect"):
            self.send_response(302)
            self.send_header("Location", "http://127.0.0.1:8765/target?case=redirect")
            self.send_header("Content-Length", "0")
            self.end_headers()
        else:
            body = b"<!doctype html><meta charset='utf-8'><title>Target</title><p>Request arrived.</p>"
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

HTTPServer(("127.0.0.1", 8765), Handler).serve_forever()
PY
python3 -u /tmp/rabbithole-phase3b-server.py
```

In the disposable Firefox instance:

1. Load RabbitHole and open `http://127.0.0.1:8765/seed`. Visit `http://127.0.0.1:8765/check?case=ordinary` before enabling the rule. Confirm the server logs `rabbithole_probe=ordinary` for that control request.
2. Open the session dashboard. Add `127.0.0.1`, enable its rule, approve the exact site-access request, and turn on automatic isolation.
3. In an ordinary default-container tab, enter `http://127.0.0.1:8765/target?case=address` in the address bar. Confirm the destination opens in a RabbitHole container. The server should log exactly one `/target?case=address` request with no Cookie header.
4. In an ordinary tab, open `http://localhost:8765/script`. After five seconds, the script navigates to the selected host. Confirm exactly one `/target?case=script` request with no Cookie header and an isolated RabbitHole tab.
5. In an ordinary tab, open `http://localhost:8765/redirect`. The unconfigured first hop reaches the loopback server; its 302 target is `127.0.0.1`. Confirm exactly one `/target?case=redirect` request with no Cookie header and an isolated RabbitHole tab. Prior redirect hops are not retroactively isolated.
6. In the dashboard, turn off the global switch and confirm a later matching address-bar navigation stays in the ordinary tab. Revoke the site's access in Firefox's RabbitHole extension settings, reopen the dashboard, and confirm the rule reports missing access and is disabled. Closing the disposable Firefox instance removes the temporary add-on.

Keep the server log open during the check. A target request carrying `rabbithole_probe=ordinary`, a duplicate ordinary target request, or an unisolated target tab is a failure. The procedure does not test whether Firefox emits an event for every cached, service-worker, same-document, prerendered, or other unobservable navigation.

## Privacy and lifecycle limits

- Firefox containers separate site cookies by context. They use ordinary browsing mode, and Firefox may retain visits in browser history. Websites can still correlate visits using IP addresses, browser fingerprints, tagged links, or other platform data. Signing into an account directly connects the session to that account. Isolation gives no guarantee about a site's recommendations.
- RabbitHole has zero telemetry or analytics and initiates zero background network requests. Explicitly submitted searches are sent to DuckDuckGo by opening its search results page. Firefox performs user-requested navigation and the sites can make their usual requests. RabbitHole stores container IDs and generated names in local ownership metadata, plus optional session names that you enter. It never derives those names from visits, reads account cookies, records visited URLs, injects scripts into websites, or clears global history.
- The sanitizer accepts absolute HTTP and HTTPS URLs. It removes recognized tracking keys and YouTube's `si` on `youtube.com`, its subdomains, and `youtu.be`. It preserves other query fields and fragments in their original form. It leaves the query intact when it recognizes credentials, signature or authentication keys, or ambiguous syntax. Websites may use tracking or signing schemes the extension cannot recognize.
- RabbitHole records each container's Firefox cookie-store ID and generated name before navigating. It checks both against Firefox's current identities and checks for any open tabs before deleting. A renamed identity is left alone when next observed. Firefox's `cookies` permission is required for selecting a cookie store when creating a tab. The narrow `activeTab` permission lets RabbitHole read the active tab's URL after the user clicks the toolbar button and chooses **Open current page**. `clipboardRead` reads clipboard text into the input only after the user clicks **Paste**. The existing manual tools request no host permissions or `tabs` permission. RabbitHole uses `contextualIdentities`, `menus`, `storage`, and `alarms` for container management, the link command, ownership, and deferred cleanup. The dashboard displays user-entered names or generated session names and live tab and window IDs, but never tab titles or addresses.
- Automatic isolation adds Firefox's `webRequest` and `webRequestBlocking` API permissions so RabbitHole can block eligible requests. The manifest declares optional HTTP and HTTPS host-pattern ranges to support user-selected domains, but RabbitHole requests only the exact hostname entered in the dashboard and requires both scheme permissions to be currently granted. Each rule and the global switch start disabled. Removing a rule also relinquishes its exact site permissions. The feature does not record navigation history or URLs.
- Automatic routing is limited to observed HTTP(S) GET main-frame requests with a valid top-level tab/frame, non-private state, and a confirmed `firefox-default` cookie store. Firefox's `speculative` request type is excluded by requiring `main_frame`; invalid or missing tab/frame context is rejected. When Firefox supplies a document lifecycle value, only `active` is accepted. RabbitHole does not inspect gesture state. Extension-page initiators, private tabs, named containers, subframes, unsupported methods, and unsupported request contexts are excluded. Eligible redirect-generated targets can be routed; RabbitHole does not claim complete redirect-chain detection.
- If Firefox cannot provide rule, permission, or tab state before RabbitHole confirms eligibility, it leaves that navigation alone, so it may continue in the ordinary tab. The feature cannot protect that failure case.
- The feature's event page registers its blocking listener synchronously. It checks the current rule and permissions for every candidate and checks them again immediately before isolated navigation. RabbitHole holds the ordinary request in Firefox's blocking event while the existing session manager creates and verifies an owned container. It then cancels the ordinary request whether isolated opening succeeds or fails. Failures raise a toolbar badge and show URL-free feedback in the popup and dashboard; the failed destination is never retried in ordinary browsing.
- Automatic isolation is experimental and does not cover every navigation. Redirect hops before a matching destination may already reach their host in the ordinary context. Cached pages, service-worker activity, same-document changes, speculative connections outside observable requests, background unload/crash windows, and other browser behavior may bypass interception. Cookie isolation does not undo existing tracking or guarantee recommendation independence.
- A short delay lets tab moves settle and gives Firefox time to restore windows on startup. Failed cleanup retains valid ownership records for a retry and later sweeps. Firefox provides separate tab-query and container-removal calls, so a tab Firefox opens after the final check can race with deletion. Firefox also controls closed-tab restore and any navigation that leaves the container.
- An abrupt crash between container creation and the ownership write can leave an empty container without a record. Disabling, removing, or replacing a temporary installation can interrupt cleanup or discard its ownership metadata. RabbitHole leaves containers without verified ownership alone. In the disposable profile, any remaining RabbitHole container can be removed manually after confirming it is yours and has no open tabs.

## Source layout

`src/background.ts` wires Firefox events and extension-page messages. `src/sessions.ts` owns the serialized session lifecycle and verifies ownership before reusing, focusing, or closing tabs. `src/ownership.ts` manages local ownership records and optional labels. `src/input.ts` distinguishes URLs and search queries. `src/destination.ts` validates and sanitizes destinations. The toolbar popup and dashboard live in `extension/` and use `src/popup.ts` and `src/dashboard.ts`. Vitest covers URL classification, clipboard reads, current-page lookup, reusable sessions, label validation and cleanup, focus, and session closure.

Firefox API references include [contextual identities](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/Work_with_contextual_identities), [tab creation](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/tabs/create), [background pages](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background), [startup events](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/runtime/onStartup), and [Firefox's data consent manifest](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/).
