// SPDX-License-Identifier: Apache-2.0
export async function fetchSeed(url, project) {
  url.searchParams.set('sha256', project.seedHash);
  for (const cache of ['force-cache', 'reload']) {
    const response = await fetch(url, { cache, signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw Error('HTTP ' + response.status);
    const bytes = await response.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
    if (hex === project.seedHash) return bytes;
    if (cache === 'force-cache') project.progress('预热包校验不匹配，重新下载一次');
  }
  throw Error('SHA-256 mismatch after reload');
}
