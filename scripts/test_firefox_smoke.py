"""Temporary installation and extension-page smoke test in native Firefox."""
import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile


def run(xpi):
    with zipfile.ZipFile(xpi) as z:
        manifest = json.loads(z.read("manifest.json"))
    addon_id = manifest["browser_specific_settings"]["gecko"]["id"]
    page = manifest["action"]["default_popup"]
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    base = f"http://127.0.0.1:{port}"

    def request(method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        req = urllib.request.Request(base + path, data=data, method=method,
                                     headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=60) as response:
                result = json.load(response)["value"]
        except urllib.error.HTTPError as error:
            raise RuntimeError(f"WebDriver {method} {path}: {error.read().decode(errors='replace')}") from error
        return result

    with tempfile.TemporaryFile(mode="w+b") as log:
        driver = subprocess.Popen(
            ["geckodriver", "--host", "127.0.0.1", "--port", str(port), "--allow-system-access"],
            stdout=log, stderr=subprocess.STDOUT,
            env={**os.environ, "MOZ_REMOTE_ALLOW_SYSTEM_ACCESS": "1"})
        session = None
        try:
            for _ in range(100):
                try:
                    if request("GET", "/status")["ready"]:
                        break
                except (OSError, urllib.error.URLError):
                    pass
                time.sleep(0.1)
            else:
                raise RuntimeError("geckodriver did not start")
            result = request("POST", "/session", {"capabilities": {"alwaysMatch": {
                "browserName": "firefox",
                "moz:firefoxOptions": {
                    "args": ["-headless"],
                    "prefs": {
                        "browser.startup.homepage": "about:blank",
                        "browser.startup.page": 0,
                    },
                },
            }}})
            session = "/session/" + result["sessionId"]
            print("Firefox", result["capabilities"]["browserVersion"], flush=True)
            installed = request("POST", session + "/moz/addon/install",
                                {"path": str(xpi.resolve()), "temporary": True})
            if installed != addon_id:
                raise AssertionError(f"Unexpected installed add-on ID: {installed!r}")
            # Resolve the real installed extension URL through Firefox itself.
            # Privileged inspection is limited to this disposable, loopback-only browser.
            request("POST", session + "/moz/context", {"context": "chrome"})
            try:
                url = request("POST", session + "/execute/sync", {
                    "script": "return WebExtensionPolicy.getByID(arguments[0]).getURL(arguments[1]);",
                    "args": [addon_id, page],
                })
            finally:
                request("POST", session + "/moz/context", {"context": "content"})
            if not isinstance(url, str) or not url.startswith("moz-extension://"):
                raise AssertionError("Firefox did not resolve the installed popup URL")
            request("POST", session + "/url", {"url": url})
            result = request("POST", session + "/execute/async", {"script": """
                const done = arguments[arguments.length - 1];
                (async () => {
                  const api = window.browser;
                  if (!api?.runtime?.getManifest) throw new Error("Extension API missing");
                  const key = "ciSmokeTemporary";
                  await api.storage.local.set({[key]: "ok"});
                  const value = (await api.storage.local.get(key))[key];
                  await api.storage.local.remove(key);
                  done({id: api.runtime.id, version: api.runtime.getManifest().version,
                        ready: document.readyState, elements: document.body.children.length,
                        storage: value, privateAllowed: await api.extension.isAllowedIncognitoAccess()});
                })().catch(error => done({error: String(error)}));
            """, "args": []})
            if not (result.get("id") == addon_id and result.get("version") == manifest["version"]
                    and result.get("ready") == "complete" and result.get("elements", 0) > 0
                    and result.get("storage") == "ok" and result.get("privateAllowed") is False):
                raise AssertionError(f"Popup smoke failed: {result!r}")
            print(json.dumps(result), flush=True)
            print("Temporary install, popup, storage and private-window policy: PASS", flush=True)
        except Exception:
            log.seek(0)
            print(log.read().decode(errors="replace")[-12000:], file=sys.stderr)
            raise
        finally:
            if session:
                try:
                    request("DELETE", session)
                except Exception:
                    pass
            driver.terminate()
            try:
                driver.wait(timeout=10)
            except subprocess.TimeoutExpired:
                driver.kill()
                driver.wait()


if __name__ == "__main__":
    run(pathlib.Path(sys.argv[1]))
