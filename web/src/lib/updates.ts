// After an update the files of the old version are gone from the server. An app that was open all the while then cannot
// load a screen or language it had not used yet; reloading brings the new version.

const KEY = 'onsite.updateReload';

export function reloadForUpdates(): void {
  window.addEventListener('vite:preloadError', () => {
    try {
      // At most once a minute, so a file that is really missing cannot cause an endless loop.
      if (Date.now() - Number(sessionStorage.getItem(KEY)) < 60_000) return;
      sessionStorage.setItem(KEY, String(Date.now()));
    } catch {
      return;
    }
    window.location.reload();
  });
}
