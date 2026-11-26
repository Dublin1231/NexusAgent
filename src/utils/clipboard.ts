/**
 * Safely copy text to clipboard with modern navigator.clipboard and legacy execCommand fallback.
 * Works seamlessly in iFrames, non-secure contexts, and modern browsers.
 *
 * @param text The string to copy to the clipboard.
 * @returns Promise<boolean> indicating whether the copy operation succeeded.
 */
export async function safeCopyText(text: string): Promise<boolean> {
  if (text === undefined || text === null) {
    return false;
  }

  // 1. Attempt modern navigator.clipboard API
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to textarea fallback (useful in iframes or unprivileged contexts)
    }
  }

  // 2. Fallback to hidden textarea with document.execCommand
  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      // Position offscreen to avoid layout shifts or scrolling
      textarea.style.position = 'fixed';
      textarea.style.top = '0';
      textarea.style.left = '0';
      textarea.style.width = '2em';
      textarea.style.height = '2em';
      textarea.style.padding = '0';
      textarea.style.border = 'none';
      textarea.style.outline = 'none';
      textarea.style.boxShadow = 'none';
      textarea.style.background = 'transparent';
      textarea.style.opacity = '0';
      textarea.setAttribute('readonly', '');

      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, textarea.value.length);

      const successful = document.execCommand('copy');
      document.body.removeChild(textarea);
      return successful;
    } catch {
      return false;
    }
  }

  return false;
}

export const copyToClipboard = safeCopyText;
