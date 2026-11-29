// API client. The short-lived access token lives only in memory; the refresh token is an
// httpOnly cookie the browser sends automatically, so no token is ever readable by page scripts.

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let accessToken = null;
let refreshing = null;
let onSessionLost = () => {};

export const setAccessToken = (t) => { accessToken = t; };
export const hasAccessToken = () => !!accessToken;
export const setSessionLostHandler = (fn) => { onSessionLost = fn; };

/** Exchange the refresh cookie for a new access token. Concurrent callers share one request. */
export function refreshSession() {
  if (!refreshing) {
    refreshing = fetch('/api/auth/refresh', { method: 'POST', headers: { 'X-Requested-With': 'SecureVault' } })
      .then(async (res) => {
        if (!res.ok) { accessToken = null; return null; }
        const data = await res.json();
        accessToken = data.accessToken;
        return data;
      })
      .catch(() => null)
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

async function parse(res) {
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  if (!res.ok) throw new ApiError(res.status, data?.error?.code || 'error', data?.error?.message || `Request failed (${res.status})`);
  return data;
}

/** JSON request. `auth: false` skips the bearer token and the silent-refresh retry. */
export async function api(method, url, body, { auth = true } = {}) {
  const send = () => fetch(url, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(auth && accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let res = await send();
  if (res.status === 401 && auth) {
    const renewed = await refreshSession();
    if (renewed) res = await send();
    else { onSessionLost(); }
  }
  return parse(res);
}

/** Upload one file with progress (fetch cannot report upload progress, XHR can). */
export function uploadFile(file, { folderId, onProgress } = {}, retried = false) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const qs = folderId ? `?folderId=${encodeURIComponent(folderId)}` : '';
    xhr.open('POST', `/api/documents${qs}`);
    xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
    xhr.setRequestHeader('Content-Type', 'application/octet-stream'); // the server detects the real type from the bytes
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onerror = () => reject(new ApiError(0, 'network', 'Network error during upload'));
    xhr.onload = async () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status === 401 && !retried) {
        const renewed = await refreshSession();
        if (renewed) return uploadFile(file, { folderId, onProgress }, true).then(resolve, reject);
        onSessionLost();
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new ApiError(xhr.status, data?.error?.code || 'error', data?.error?.message || 'Upload failed'));
    };
    xhr.send(file);
  });
}
