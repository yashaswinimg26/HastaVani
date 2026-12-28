"""Older e2e scripts predate the v25 consent gate. Run them with PYTHONPATH=tests-e2e and every browser context
starts with cloud consent already given (the way a user who clicked "I agree" would). e2e_v25.py tests the gate itself
and is not affected because it sets PYTHONPATH-free (run it without this path)."""
import json, os
if os.environ.get("HASTAVANI_TEST_CONSENT", "1") == "1":
    try:
        from playwright.async_api import Browser
        _SCRIPT = "try{if(!localStorage.getItem('hastavani-cloud-consent-v1'))localStorage.setItem('hastavani-cloud-consent-v1'," + json.dumps(json.dumps({"granted": True, "version": 1, "at": "test"})) + ")}catch(e){}"
        _nc, _np = Browser.new_context, Browser.new_page
        async def new_context(self, *a, **k):
            k.setdefault('bypass_csp', True)  # test scripts evaluate strings; the CSP itself is tested in e2e_v25.py
            c = await _nc(self, *a, **k); await c.add_init_script(_SCRIPT); return c
        async def new_page(self, *a, **k):
            c = await new_context(self, *a, **k); return await c.new_page()
        Browser.new_context, Browser.new_page = new_context, new_page
    except Exception:
        pass
