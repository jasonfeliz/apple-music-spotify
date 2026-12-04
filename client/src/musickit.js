export function loadMusicKit() {
  if (window.MusicKit) return Promise.resolve(window.MusicKit);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('MusicKit did not load. Check the network connection and reload the page.'));
    }, 15000);
    document.addEventListener('musickitloaded', () => {
      clearTimeout(timer);
      if (window.MusicKit) resolve(window.MusicKit);
      else reject(new Error('MusicKit did not load.'));
    }, { once: true });
  });
}

let configuredToken = '';

export async function musicInstance(developerToken, appName) {
  const MusicKit = await loadMusicKit();
  if (configuredToken === developerToken && typeof MusicKit.getInstance === 'function') {
    try {
      const existing = MusicKit.getInstance();
      if (existing) return existing;
    } catch {
      // Configure below.
    }
  }
  try {
    const instance = await MusicKit.configure({
      developerToken,
      app: { name: appName || 'Apple Music to Spotify', build: '1.0.0' },
    });
    configuredToken = developerToken;
    return instance?.authorize ? instance : MusicKit.getInstance();
  } catch (err) {
    if (typeof MusicKit.getInstance === 'function') {
      const existing = MusicKit.getInstance();
      if (existing) {
        configuredToken = developerToken;
        return existing;
      }
    }
    throw err;
  }
}
