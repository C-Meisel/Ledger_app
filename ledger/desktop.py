"""Run Ledger as a desktop window: the Flask server on 127.0.0.1 plus a native
macOS (WebKit) window. Falls back to your default browser if pywebview is missing.

    python desktop.py
"""
import os
import socket
import threading
import time
import webbrowser

from werkzeug.serving import make_server

import server

HERE = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(HERE, "Ledger.app")
ICON = os.path.join(HERE, "app_icon.png")      # already rounded: used only if Ledger.app is missing


def set_dock_icon():
    """The window runs inside the Python process, so without this the Dock shows Python's icon
    while Ledger is open. Uses the icon macOS draws for Ledger.app (its AppIcon.icns is full-bleed and
    macOS rounds it), so the Dock matches Finder. Skipped quietly if AppKit is missing."""
    try:
        from AppKit import NSApplication, NSImage, NSWorkspace
        if os.path.isdir(APP):
            image = NSWorkspace.sharedWorkspace().iconForFile_(APP)
        else:
            image = NSImage.alloc().initWithContentsOfFile_(ICON)
        if image is not None:
            NSApplication.sharedApplication().setApplicationIconImage_(image)
    except Exception as exc:
        print(f"dock icon not set: {exc}")


def free_port(preferred):
    with socket.socket() as s:
        try:
            s.bind(("127.0.0.1", preferred))
            return preferred
        except OSError:
            s.bind(("127.0.0.1", 0))
            return s.getsockname()[1]


def main():
    port = free_port(server.PORT)
    httpd = make_server("127.0.0.1", port, server.app, threaded=True)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{port}/"
    try:
        import webview
    except ImportError:
        webbrowser.open(url)
        while True:
            time.sleep(3600)
    webview.create_window("Ledger", url, width=1600, height=1000, min_size=(1000, 700), background_color="#F6F5F1")
    set_dock_icon()
    webview.start()
    httpd.shutdown()


if __name__ == "__main__":
    main()
