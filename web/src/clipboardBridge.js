// One clipboard for the whole app: the system clipboard, through
// navigator.clipboard. Excalidraw (copy, cut, paste, context menu) and AI
// Assist's Copy buttons all go through it.
//
// Inside the Android app, the WebView won't let the page read the clipboard
// (navigator.clipboard.read/readText are refused), and writes after an await
// can lose the user gesture. There, the native bridge (window.Android, see
// FileBridge.kt) reads and writes the real system clipboard instead. In
// browsers nothing changes, except that on touch screens copy and paste give
// visible feedback.
//
// Imported first in main.jsx, so it is in place before Excalidraw loads.

const EXCALIDRAW_CLIPBOARD = '{"type":"excalidraw/clipboard"';

const nativeBridge =
  typeof window.Android?.readClipboardText === "function" &&
  typeof window.Android?.writeClipboardText === "function"
    ? window.Android
    : null;

const isTouchScreen = () =>
  window.matchMedia?.("(pointer: coarse)").matches ?? false;

let feedback = null;

/** DrawingEditor registers a toast here: (message, { error }) => void. */
export function setClipboardFeedback(fn) {
  feedback = fn;
  return () => {
    if (feedback === fn) feedback = null;
  };
}

function notify(message, error = false) {
  if (isTouchScreen()) feedback?.(message, { error });
}

function install() {
  if (!navigator.clipboard) {
    if (!nativeBridge) return; // insecure context in a plain browser
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {},
    });
  }
  const clipboard = navigator.clipboard;
  const original = {
    read: clipboard.read?.bind(clipboard),
    readText: clipboard.readText?.bind(clipboard),
    writeText: clipboard.writeText?.bind(clipboard),
  };

  clipboard.writeText = async (text) => {
    const value = String(text ?? "");
    if (nativeBridge?.writeClipboardText(value)) {
      if (value.startsWith(EXCALIDRAW_CLIPBOARD)) notify("Copied");
      return;
    }
    if (!original.writeText) throw new Error("Clipboard is not available.");
    await original.writeText(value);
    if (value.startsWith(EXCALIDRAW_CLIPBOARD)) notify("Copied");
  };

  clipboard.readText = async () => {
    if (nativeBridge) {
      const text = nativeBridge.readClipboardText() ?? "";
      if (!text) notify("Nothing to paste: the clipboard is empty.", true);
      return text;
    }
    if (!original.readText) throw new Error("Clipboard is not available.");
    try {
      return await original.readText();
    } catch (error) {
      notify(
        "Couldn't read the clipboard. Allow clipboard access, or paste with the keyboard.",
        true,
      );
      throw error;
    }
  };

  // Excalidraw tries read() first and falls back to readText(). In the app,
  // read() always fails, so send it straight to the native readText().
  clipboard.read = async () => {
    if (nativeBridge || !original.read) {
      throw new DOMException(
        "Rich clipboard reads are not available here.",
        "NotAllowedError",
      );
    }
    return original.read();
  };
}

install();

/**
 * Excalidraw handles every `copy`/`cut` event while the drawing editor has
 * focus, and writes the selected shapes to the clipboard, even when no
 * shapes are selected. The editor keeps focus while you use the AI Assist
 * panel, so selecting reply text and choosing Copy (Android's text toolbar,
 * or Ctrl+C) put an empty shape list on the clipboard instead of the text.
 *
 * This lets the browser's normal text copy run instead when text is
 * selected on the page, or when no shapes are selected. Copying selected
 * shapes is unchanged. Returns a cleanup function.
 */
export function installTextCopyGuard({ getAppState }) {
  const onCopyOrCut = (event) => {
    const target = event.target;
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest("input, textarea"))
    ) {
      return; // text fields: Excalidraw already leaves these alone
    }
    const hasTextSelection = Boolean(window.getSelection()?.toString());
    const selectedIds = getAppState().selectedElementIds ?? {};
    const hasSelectedShapes = Object.values(selectedIds).some(Boolean);
    if (hasTextSelection || !hasSelectedShapes) {
      // Keep it from Excalidraw's document listener; the default copy of
      // the selected text (if any) still happens.
      event.stopImmediatePropagation();
    }
  };
  window.addEventListener("copy", onCopyOrCut, true);
  window.addEventListener("cut", onCopyOrCut, true);
  return () => {
    window.removeEventListener("copy", onCopyOrCut, true);
    window.removeEventListener("cut", onCopyOrCut, true);
  };
}
