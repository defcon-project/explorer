type BootData = { stats?: unknown; dashboardOverview?: unknown };

let readAtMs: number | null = null;

/** When this page read the data the server put into it; `null` when the page carried none. */
export function bootDataReadAt(): number | null {
  return readAtMs;
}

/** Read inert JSON; executable inline scripts remain forbidden by CSP. */
export function readBootData(): BootData | null {
  const element = document.getElementById('deftrack-boot');
  if (!element) return null;
  try {
    const data: unknown = JSON.parse(element.textContent || 'null');
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    readAtMs = Date.now();
    return data as BootData;
  } catch {
    // Missing or malformed preload data must not prevent normal API loading.
    return null;
  } finally {
    element.remove();
  }
}
