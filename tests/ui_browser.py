"""Manual UI tests only. Keep installed Chrome out of the worker toolchain."""

def launch_ui_browser(pw):
    # Chromium 541310282, comment 16. Avoid the two startup password probes on Windows.
    return pw.chromium.launch(channel="chrome", headless=True, args=[
        "--disable-background-networking",
        "--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill",
    ])
