"""Smoke test of the exported web build with a mocked Supabase backend.

Builds nothing itself – export first:
  cd app && EXPO_PUBLIC_SUPABASE_URL=https://demo.supabase.co \
            EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=demo npx expo export --platform web
  python3 -I tests/web/smoke.py app/dist /tmp/smoke-screens

Needs: pip install playwright pillow, and Chrome (or `python -m playwright install chromium`).
"""
import base64
import http.server
import io
import json
import os
import re
import sys
import threading
import time
from functools import partial

from PIL import Image
from playwright.sync_api import sync_playwright

DIST, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)

USER_ID = "11111111-2222-3333-4444-555555555555"
SUPABASE = "https://demo.supabase.co"
NOW = time.time()


# ------------------------------------------------------------ static server --
class SpaHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_head(self):
        path = self.translate_path(self.path)
        if not os.path.exists(path) and not os.path.exists(path + ".html"):
            self.path = "/index.html"
        return super().send_head()


server = http.server.ThreadingHTTPServer(("127.0.0.1", 8091), partial(SpaHandler, directory=DIST))
threading.Thread(target=server.serve_forever, daemon=True).start()
BASE = "http://127.0.0.1:8091"

# ------------------------------------------------------------------- data ----
def iso(offset_s=0):
    return time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(NOW + offset_s))


PRESETS = [
    dict(id="slow-push-in", title="Slow Push-In", description="Smooth cinematic dolly toward your subject.",
         category="camera", mode="image", credit_cost=8, pro_only=False, default_prompt="The subject of the photo",
         prompt_required=False),
    dict(id="crash-zoom", title="Crash Zoom", description="A fast, punchy zoom.", category="camera", mode="image",
         credit_cost=8, pro_only=False, default_prompt="The subject", prompt_required=False),
    dict(id="drone-reveal", title="Drone Reveal", description="Pull back and rise.", category="camera",
         mode="image", credit_cost=14, pro_only=True, default_prompt="The scene", prompt_required=False),
    dict(id="cinematic-shot", title="Cinematic Shot", description="Describe any scene.", category="text",
         mode="text", credit_cost=8, pro_only=False, default_prompt="", prompt_required=True),
]
for i, p in enumerate(PRESETS):
    p.update(model="x/y", image_field="image_url", prompt_template="{{prompt}}", params={}, provider_cost_usd=0.2,
             preview_video_url=None, thumbnail_url=None, sort_order=i, is_active=True, created_at=iso(), updated_at=iso())

PROFILE = dict(id=USER_ID, credits=42, plan="free", plan_expires_at=None, is_blocked=False,
               created_at=iso(), updated_at=iso())
PRODUCTS = [dict(store_product_id="credits_100", kind="consumable", credits=100, title="100 credits",
                 sort_order=1, is_active=True, created_at=iso())]


def job(jid, preset, status, offset, prompt=None, output=None, error=None):
    return dict(id=jid, user_id=USER_ID, preset_id=preset, status=status, user_prompt=prompt, credit_cost=8,
                output_path=output, input_image_path=None, input_purged_at=None, error=error,
                created_at=iso(offset), completed_at=None if status in ("pending", "running") else iso(offset + 60))


JOBS = [
    job("aaaaaaaa-0000-0000-0000-000000000001", "slow-push-in", "running", -40, "me waving"),
    job("aaaaaaaa-0000-0000-0000-000000000002", "crash-zoom", "succeeded", -3600, None,
        f"{USER_ID}/aaaaaaaa-0000-0000-0000-000000000002.mp4"),
    job("aaaaaaaa-0000-0000-0000-000000000003", "cinematic-shot", "failed", -7200, "a harbour at dawn",
        None, "provider_error: boom"),
]

calls = {"generate": [], "upload": [], "sign": []}


def handle(route):
    req = route.request
    url = req.url
    path = url[len(SUPABASE):] if url.startswith(SUPABASE) else url
    if req.method == "OPTIONS":
        return route.fulfill(status=200, headers=cors())
    if path.startswith("/rest/v1/profiles"):
        return json_reply(route, PROFILE)
    if path.startswith("/rest/v1/presets"):
        return json_reply(route, PRESETS)
    if path.startswith("/rest/v1/products"):
        return json_reply(route, PRODUCTS)
    if path.startswith("/rest/v1/jobs"):
        return json_reply(route, JOBS)
    if path.startswith("/storage/v1/object/sign/"):
        calls["sign"].append(path)
        return json_reply(route, {"signedURL": "/object/sign/x?token=t"})
    if path.startswith("/storage/v1/object/inputs/"):
        calls["upload"].append({"path": path, "type": req.headers.get("content-type"), "size": len(req.post_data_buffer or b"")})
        return json_reply(route, {"Key": path, "Id": "obj"})
    if path.startswith("/functions/v1/generate"):
        body = json.loads(req.post_data or "{}")
        calls["generate"].append(body)
        new_job = job("bbbbbbbb-0000-0000-0000-000000000009", body["preset_id"], "running", 0, body.get("prompt"))
        JOBS.insert(0, new_job)
        return json_reply(route, {"job": new_job}, status=202)
    if path.startswith("/auth/v1/"):
        return json_reply(route, {"id": USER_ID, "email": "test@example.com", "aud": "authenticated"})
    return route.fulfill(status=404, body="not mocked: " + path)


def cors():
    return {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "GET,POST,PATCH,DELETE,OPTIONS",
    }


def json_reply(route, payload, status=200):
    route.fulfill(status=status, headers={**cors(), "content-type": "application/json"}, body=json.dumps(payload))


def fake_session():
    def b64(obj):
        return base64.urlsafe_b64encode(json.dumps(obj).encode()).decode().rstrip("=")

    exp = int(NOW) + 3600
    token = f"{b64({'alg': 'HS256', 'typ': 'JWT'})}.{b64({'sub': USER_ID, 'exp': exp, 'role': 'authenticated', 'email': 'test@example.com', 'aud': 'authenticated'})}.sig"
    return {
        "access_token": token,
        "token_type": "bearer",
        "expires_in": 3600,
        "expires_at": exp,
        "refresh_token": "fake-refresh",
        "user": {"id": USER_ID, "email": "test@example.com", "aud": "authenticated", "role": "authenticated",
                 "app_metadata": {}, "user_metadata": {}, "created_at": iso()},
    }


# --------------------------------------------------------------- the test ----
errors = []
results = []


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(("PASS " if ok else "FAIL ") + name + (f" – {detail}" if detail and not ok else ""))


img = Image.new("RGB", (2400, 1600), (120, 80, 200))
buf = io.BytesIO()
img.save(buf, format="JPEG")
photo = os.path.join(OUT, "photo.jpg")
open(photo, "wb").write(buf.getvalue())

with sync_playwright() as pw:
    chrome = os.environ.get("CHROME_PATH", "/usr/bin/google-chrome")
    launch_args = {"executable_path": chrome} if os.path.exists(chrome) else {}
    browser = pw.chromium.launch(args=["--no-sandbox"], **launch_args)
    ctx = browser.new_context(viewport={"width": 430, "height": 900}, device_scale_factor=2)
    page = ctx.new_page()
    page.on("console", lambda m: m.type == "error" and errors.append(m.text))
    page.on("pageerror", lambda e: errors.append("PAGEERROR " + str(e)))
    page.on("dialog", lambda d: (errors.append("DIALOG " + d.message) if "Generating" in d.message else None, d.accept()))
    ctx.route(re.compile(r"^https://demo\.supabase\.co/.*"), handle)

    # 1. signed out → login
    page.goto(BASE + "/")
    page.get_by_text("Turn photos into cinematic videos").wait_for(timeout=20000)
    check("login screen renders", page.get_by_placeholder("Password").is_visible()
          and page.get_by_text("Create one").is_visible())

    # create-account mode needs a long enough password before the button enables
    page.get_by_text("Create one").click()
    page.get_by_placeholder("you@example.com").fill("new@example.com")
    page.get_by_placeholder("Password (min 8 characters)").fill("short")
    create = page.get_by_role("button", name="Create account")
    check("create account disabled for short password", create.is_disabled())
    page.get_by_placeholder("Password (min 8 characters)").fill("long-enough-password")
    check("create account enabled for valid input", create.is_enabled())
    page.get_by_text("Log in", exact=True).last.click()
    page.screenshot(path=f"{OUT}/1-login.png")

    # 2. signed in → presets
    page.evaluate("([k, v]) => localStorage.setItem(k, v)", ["sb-demo-auth-token", json.dumps(fake_session())])
    page.goto(BASE + "/")
    page.get_by_text("Slow Push-In").first.wait_for(timeout=20000)
    check("preset grid renders", page.get_by_text("Cinematic Shot").first.is_visible())
    check("credit badge shows balance", page.get_by_text("⚡ 42").first.is_visible())
    page.screenshot(path=f"{OUT}/2-create-tab.png")

    # 3. text preset → generate → job screen
    page.get_by_text("Cinematic Shot").first.click()
    page.get_by_placeholder("Describe the scene…").wait_for(timeout=10000)
    page.get_by_placeholder("Describe the scene…").fill("a quiet harbour at dawn")
    page.screenshot(path=f"{OUT}/3-create-text.png")
    page.get_by_text("Generate · ⚡ 8").click()
    page.get_by_text("Generating your video").wait_for(timeout=10000)
    body = calls["generate"][-1] if calls["generate"] else {}
    check("generate called with text prompt", body.get("preset_id") == "cinematic-shot"
          and body.get("prompt") == "a quiet harbour at dawn"
          and re.fullmatch(r"[0-9a-f-]{36}", body.get("idempotency_key", "")) is not None, json.dumps(body))
    page.screenshot(path=f"{OUT}/4-job-running.png")

    # 4. image preset → pick photo → upload + generate
    page.goto(BASE + "/create/slow-push-in")
    page.get_by_text("Choose a photo").wait_for(timeout=15000)
    with page.expect_file_chooser() as fc:
        page.get_by_text("Choose a photo").click()
    fc.value.set_files(photo)
    page.wait_for_timeout(1500)
    page.screenshot(path=f"{OUT}/5-create-image.png")
    page.get_by_text("Generate · ⚡ 8").click()
    page.get_by_text("Generating your video").wait_for(timeout=15000)
    up = calls["upload"][-1] if calls["upload"] else {}
    gen = calls["generate"][-1]
    check("image uploaded to own folder as JPEG", up.get("path", "").startswith(f"/storage/v1/object/inputs/{USER_ID}/")
          and up.get("type", "").startswith("image/jpeg") and up.get("size", 0) > 1000, json.dumps(up))
    check("generate got the uploaded image path", (gen.get("image_path") or "").startswith(USER_ID + "/")
          and gen.get("preset_id") == "slow-push-in", json.dumps(gen))

    # 5. library
    page.goto(BASE + "/library")
    page.get_by_text("Library").first.wait_for(timeout=15000)
    page.wait_for_timeout(1000)
    check("library lists jobs", page.get_by_text("Ready").first.is_visible() and page.get_by_text("Failed").first.is_visible())
    page.screenshot(path=f"{OUT}/6-library.png")

    # 6. finished job screen
    page.goto(BASE + "/job/aaaaaaaa-0000-0000-0000-000000000002")
    page.get_by_text("Download").wait_for(timeout=15000)
    check("finished job shows web download button", page.get_by_text("Download").is_visible())
    page.screenshot(path=f"{OUT}/7-job-done.png")

    # 7. failed job screen
    page.goto(BASE + "/job/aaaaaaaa-0000-0000-0000-000000000003")
    page.get_by_text("This one didn't work").wait_for(timeout=15000)
    check("failed job explains refund", page.get_by_text("were refunded").first.is_visible())

    # 8. account + store
    page.goto(BASE + "/account")
    page.get_by_text("credits available").wait_for(timeout=15000)
    page.screenshot(path=f"{OUT}/8-account.png")
    page.get_by_text("Get more credits").click()
    page.get_by_text("Purchases are not available in this build.").wait_for(timeout=10000)
    check("store explains purchases are app-only on web", True)
    page.screenshot(path=f"{OUT}/9-store.png")

    browser.close()

server.shutdown()

# realtime websocket + mocked image URLs failing is expected; anything else is a bug
noise = re.compile(r"websocket|realtime|Failed to load resource|ERR_NAME_NOT_RESOLVED|404", re.I)
real_errors = [e for e in errors if not noise.search(e)]
check("no unexpected console errors", not real_errors, " | ".join(real_errors[:5]))

failed = [r for r in results if not r[1]]
print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
sys.exit(1 if failed else 0)
