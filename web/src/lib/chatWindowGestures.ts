export const DRAWER_EXPAND_THRESHOLD_VH = 76;
export const DRAWER_EXIT_FULLSCREEN_THRESHOLD_VH = 88;
export const DRAWER_COLLAPSE_THRESHOLD_VH = 26;
export const DRAWER_FLING_VELOCITY_PX_PER_MS = 0.45;
export const KEYBOARD_OPEN_DELTA_PX = 120;

export type DrawerSnapZone = 'expand' | 'resize' | 'collapse';

export interface DrawerDragOptions {
  /** Whether the drawer started this drag gesture in fullscreen (`expanded`) state. */
  isExpanded?: boolean;
  /** Signed vertical velocity in px/ms: positive = dragging downward, negative = dragging upward. */
  velocityDownPxPerMs?: number;
}

export interface DrawerDragPreview {
  nextPx: number;
  nextVh: number;
  snapZone: DrawerSnapZone;
  label: string;
}

/**
 * Pure deterministic calculation of chat drawer drag height and snap-zone HUD feedback.
 * Positive `deltaY` means dragging upward (startY - currentY > 0).
 *
 * Uses asymmetric hysteresis when starting from fullscreen (`isExpanded = true`) so a natural
 * short downward pull (~12% / ~90px) or flick cleanly exits fullscreen back to half-screen
 * instead of snapping stubbornly back to 100%.
 */
export function computeDrawerDragPreview(
  startHeightPx: number,
  deltaY: number,
  viewportHeightPx: number,
  options?: DrawerDragOptions,
): DrawerDragPreview {
  const vh = Math.max(1, viewportHeightPx);
  const nextPx = Math.max(vh * 0.16, Math.min(vh, startHeightPx + deltaY));
  const nextVh = (nextPx / vh) * 100;
  const isExpanded = Boolean(options?.isExpanded);
  const velocityDown = options?.velocityDownPxPerMs ?? 0;

  // Collapse check (very low height <= 26%, OR fast downward fling from half-screen;
  // from fullscreen, fast downward flick lands gently in half-screen unless dragged all the way down)
  if (
    nextVh <= DRAWER_COLLAPSE_THRESHOLD_VH ||
    (!isExpanded && velocityDown >= DRAWER_FLING_VELOCITY_PX_PER_MS && deltaY <= -56)
  ) {
    return {
      nextPx,
      nextVh,
      snapZone: 'collapse',
      label: '松手收起为悬浮球',
    };
  }

  if (isExpanded) {
    // From fullscreen: pulling down >= ~12% OR moderate downward flick cleanly exits fullscreen to half-screen
    if (
      nextVh <= DRAWER_EXIT_FULLSCREEN_THRESHOLD_VH ||
      (velocityDown >= DRAWER_FLING_VELOCITY_PX_PER_MS && deltaY <= -36)
    ) {
      return {
        nextPx,
        nextVh,
        snapZone: 'resize',
        label: `松手切回半屏 · ${Math.min(72, Math.max(46, Math.round(nextVh)))}%`,
      };
    }
    return {
      nextPx,
      nextVh,
      snapZone: 'expand',
      label: '继续下拉退出全屏',
    };
  }

  // From half-screen: pulling up past 76% OR crisp upward flick enters fullscreen
  if (
    nextVh >= DRAWER_EXPAND_THRESHOLD_VH ||
    (velocityDown <= -DRAWER_FLING_VELOCITY_PX_PER_MS && deltaY >= 48)
  ) {
    return {
      nextPx,
      nextVh,
      snapZone: 'expand',
      label: '松手进入全屏对话',
    };
  }

  return {
    nextPx,
    nextVh,
    snapZone: 'resize',
    label: `调节高度 · ${Math.round(nextVh)}%`,
  };
}

/**
 * Computes the clamped half-screen height percentage when releasing in `resize` zone.
 * When exiting from fullscreen via a quick downward swipe, lands at a comfortable <=64% height
 * so the background page immediately becomes clearly visible again.
 */
export function resolveTargetHalfHeightVh(
  finalVh: number,
  wasExpanded: boolean,
): number {
  if (wasExpanded) {
    return Math.round(Math.max(46, Math.min(64, finalVh > 70 ? 58 : finalVh)));
  }
  return Math.round(Math.max(36, Math.min(74, finalVh)));
}

export interface EnterKeyCheckInput {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode?: number;
  isTouchDevice: boolean;
}

/**
 * IME-safe Enter key submission policy:
 * - Never submits during CJK IME composition (`isComposing` or Android `keyCode === 229`).
 * - On touch soft keyboards (`isTouchDevice === true`), Enter inserts a newline so users never
 *   accidentally fire half-typed Chinese/English messages (tap the Send button to send).
 * - On desktop hardware keyboards, Enter sends and Shift+Enter inserts a newline.
 */
export function shouldSubmitOnEnterKey(input: EnterKeyCheckInput): boolean {
  if (input.key !== 'Enter') return false;
  if (input.shiftKey) return false;
  if (input.isComposing || input.keyCode === 229) return false;
  if (input.isTouchDevice) return false;
  return true;
}

export interface KeyboardViewportInput {
  winState: 'collapsed' | 'half' | 'expanded';
  halfHeightVh: number;
  visualViewportHeight: number;
  layoutViewportHeight: number;
  offsetTop?: number;
}

export interface KeyboardSafeDrawerMetrics {
  keyboardOpen: boolean;
  heightPx: number;
  bottomOffsetPx: number;
}

/**
 * Computes exact pixel height and bottom offset so the chat drawer stays cleanly glued
 * above the mobile soft keyboard without pushing the header off-screen or cramping messages.
 */
export function computeKeyboardSafeDrawerMetrics(
  input: KeyboardViewportInput,
): KeyboardSafeDrawerMetrics {
  const vvH = Math.max(220, Math.round(input.visualViewportHeight));
  const lvH = Math.max(vvH, Math.round(input.layoutViewportHeight));
  const offsetTop = Math.max(0, Math.round(input.offsetTop ?? 0));
  const keyboardOpen = lvH - vvH >= KEYBOARD_OPEN_DELTA_PX;
  const bottomOffsetPx = Math.max(0, lvH - vvH - offsetTop);

  if (input.winState === 'expanded') {
    return {
      keyboardOpen,
      heightPx: vvH,
      bottomOffsetPx,
    };
  }

  if (keyboardOpen) {
    // Give generous reading + typing room right above the keyboard without covering the status bar
    const target = Math.min(vvH - 12, Math.max(240, Math.round(vvH * 0.9)));
    return {
      keyboardOpen: true,
      heightPx: target,
      bottomOffsetPx,
    };
  }

  const clampedVh = Math.max(36, Math.min(75, input.halfHeightVh));
  return {
    keyboardOpen: false,
    heightPx: Math.max(260, Math.round(vvH * (clampedVh / 100))),
    bottomOffsetPx: 0,
  };
}
