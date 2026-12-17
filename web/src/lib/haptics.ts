/**
 * Subtle tactile feedback helper for Android WebView / mobile browsers.
 * Silently no-ops on environments without Vibration API support.
 */
export function hapticTap(durationMs = 8): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(durationMs);
    }
  } catch {
    // Ignore vibration permission / unsupported errors
  }
}

export function hapticSuccess(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([10, 28, 12]);
    }
  } catch {
    // Ignore
  }
}
