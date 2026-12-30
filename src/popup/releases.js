// Fixed endpoint, metadata only. Never load a URL or code from a release.
const endpoint = 'https://api.github.com/repos/KyokaCW/Sefirah-Translate/releases/latest';

export function compare(tag, installed) {
  function parts(value) {
    if (typeof value !== 'string' || !/^v?\d{1,5}(\.\d{1,5}){2,3}$/.test(value)) throw Error('version');
    return value.replace(/^v/,'').split('.').map(Number);
  }
  const a = parts(tag), b = parts(installed);
  for (let i=0;i<4;i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff) return Math.sign(diff);
  }
  return 0;
}

export async function checkRelease(force = false) {
  const local = chrome.storage.local;
  const {releaseCheck:prev} = await local.get('releaseCheck');
  const age = Date.now() - prev?.at;
  let tag = prev?.tag;
  if (force || !(age >= 0 && age < (tag ? 86400000 : 3600000))) {
    try {
      const response = await fetch(endpoint, {credentials:'omit', referrerPolicy:'no-referrer',
        redirect:'error',cache:'no-store',signal:AbortSignal.timeout(6000)});
      if (!response.ok) throw Error('http');
      const data = await response.json();
      if (data.draft || data.prerelease) throw Error('unstable');
      compare(data.tag_name,'0.0.0');
      tag = data.tag_name;
    } catch { tag = null; }
    await local.set({releaseCheck:{at:Date.now(),tag}});
  }
  if (!tag) return 'GitHub’a ulaşılamadı. Çeviri etkilenmez.';
  const diff = compare(tag,chrome.runtime.getManifest().version);
  return diff > 0 ? 'Yeni sürüm mevcut · '+tag : diff < 0 ? 'Kurulu sürüm daha yeni · GitHub '+tag : 'Güncel · '+tag;
}
