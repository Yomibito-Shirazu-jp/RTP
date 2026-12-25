/**
 * Reliable browser file download helper that works across desktop browsers and iframe previews:
 * - Prepends UTF-8 BOM for CSV files so Japanese text opens cleanly in Excel.
 * - Appends the anchor to document.body before clicking and defers cleanup + URL.revokeObjectURL
 *   so browsers never abort the download mid-flight.
 * - Also supports clipboard copy fallback when an embedded iframe sandbox blocks downloads.
 */
export interface DownloadPayload {
  filename: string;
  content: string;
  mimeType: string;
  /** Milliseconds before revoking blobUrl. Pass 0 to let the caller revoke it on cleanup. Defaults to 120_000. */
  autoRevokeMs?: number;
}

export function triggerBrowserDownload(payload: DownloadPayload): {
  ok: boolean;
  blobUrl: string;
  byteLength: number;
} {
  const isCsv =
    payload.filename.toLowerCase().endsWith('.csv') ||
    payload.mimeType.toLowerCase().includes('text/csv');
  const finalContent =
    isCsv && !payload.content.startsWith('\uFEFF')
      ? `\uFEFF${payload.content}`
      : payload.content;

  const blob = new Blob([finalContent], { type: payload.mimeType });
  const blobUrl = URL.createObjectURL(blob);

  let ok = false;
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = payload.filename;
    a.rel = 'noopener noreferrer';
    a.style.position = 'fixed';
    a.style.left = '-9999px';
    a.style.top = '-9999px';
    document.body.appendChild(a);
    a.click();
    ok = true;
    window.setTimeout(() => {
      if (a.parentNode) {
        a.parentNode.removeChild(a);
      }
    }, 2000);
  } catch {
    ok = false;
  }

  const revokeDelay = payload.autoRevokeMs ?? 120_000;
  if (revokeDelay > 0) {
    window.setTimeout(() => {
      URL.revokeObjectURL(blobUrl);
    }, revokeDelay);
  }

  return { ok, blobUrl, byteLength: blob.size };
}

export async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback (works in stricter iframe contexts)
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
