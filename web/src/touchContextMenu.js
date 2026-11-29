// Long-press on the canvas opens Excalidraw's own context menu (the same one
// right-click opens on desktop), on phones and tablets.
//
// Excalidraw has a long-press timer of its own, but it is cancelled by *any*
// touchmove, and a resting finger always jitters a little, so in practice it
// rarely fires. Android Chrome sends a native `contextmenu` on long press;
// iOS Safari and many WebViews don't. This fills the gap: a touch that stays
// within a few pixels for LONG_PRESS_MS sends Excalidraw's canvas the same
// `contextmenu` event a right-click would, so the menu, its items and its
// placement (kept inside the viewport) all come from Excalidraw.

const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE_PX = 10;
const CANVAS_SELECTOR = "canvas.excalidraw__canvas.interactive";

/** Returns a cleanup function. */
export function installTouchContextMenu({ getAppState }) {
  let press = null; // { pointerId, x, y, target, timer }

  const cancel = () => {
    if (!press) return;
    window.clearTimeout(press.timer);
    press = null;
  };

  const open = () => {
    const current = press;
    press = null;
    if (!current?.target.isConnected) return;
    const appState = getAppState();
    // Same rule as Excalidraw for touch: only with the selection tool, so
    // drawing, erasing, panning etc. never pop the menu up.
    if (appState.activeTool?.type !== "selection") return;
    if (appState.contextMenu) return; // already opened (e.g. native event)

    current.target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: current.x,
        clientY: current.y,
        screenX: current.x,
        screenY: current.y,
        button: 2,
      }),
    );
    try {
      navigator.vibrate?.(10); // light haptic tick where supported
    } catch {
      // ignore
    }
  };

  const onPointerDown = (event) => {
    if (event.pointerType !== "touch") return;
    if (press) {
      cancel(); // a second finger: pinch-zoom or two-finger pan
      return;
    }
    if (!event.target.matches?.(CANVAS_SELECTOR)) return;
    press = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      target: event.target,
      timer: window.setTimeout(open, LONG_PRESS_MS),
    };
  };

  const onPointerMove = (event) => {
    if (!press || event.pointerId !== press.pointerId) return;
    const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
    if (moved > MOVE_TOLERANCE_PX) cancel(); // dragging or scrolling
  };

  const onPointerEnd = (event) => {
    if (press && event.pointerId === press.pointerId) cancel();
  };

  // The browser's own long-press contextmenu got there first: Excalidraw
  // handles that one, so don't open the menu a second time.
  const onContextMenu = (event) => {
    if (event.isTrusted) cancel();
  };

  const options = { capture: true, passive: true };
  document.addEventListener("pointerdown", onPointerDown, options);
  document.addEventListener("pointermove", onPointerMove, options);
  document.addEventListener("pointerup", onPointerEnd, options);
  document.addEventListener("pointercancel", onPointerEnd, options);
  document.addEventListener("contextmenu", onContextMenu, true);
  window.addEventListener("blur", cancel);

  return () => {
    cancel();
    document.removeEventListener("pointerdown", onPointerDown, options);
    document.removeEventListener("pointermove", onPointerMove, options);
    document.removeEventListener("pointerup", onPointerEnd, options);
    document.removeEventListener("pointercancel", onPointerEnd, options);
    document.removeEventListener("contextmenu", onContextMenu, true);
    window.removeEventListener("blur", cancel);
  };
}
