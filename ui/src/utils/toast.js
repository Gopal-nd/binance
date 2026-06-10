/**
 * Triggers a premium custom toast notification across the app.
 * @param {string} message - Notification text
 * @param {'success' | 'error' | 'warning' | 'info'} type - Toast theme
 */
export function showToast(message, type = 'success') {
  window.dispatchEvent(new CustomEvent('toast', {
    detail: { message, type }
  }));
}
