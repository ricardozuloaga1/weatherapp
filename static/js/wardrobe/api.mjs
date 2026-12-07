/** CSRF-aware JSON and FormData HTTP client for the local Flask server. */

export function createApiClient(csrfToken) {
  async function request(path, { method = 'GET', body } = {}) {
    const opts = { method, headers: {} };
    if (method !== 'GET') {
      opts.headers['X-CSRF-Token'] = csrfToken;
    }
    if (body !== undefined) {
      if (body instanceof FormData) {
        opts.body = body;
      } else {
        opts.headers['Content-Type'] = 'application/json';
        opts.body = JSON.stringify(body);
      }
    }
    const response = await fetch(path, opts);
    let data;
    try {
      data = await response.json();
    } catch {
      throw new Error('The local server is unavailable. Try again.');
    }
    if (!response.ok) {
      throw new Error(data.error || 'Unable to complete this action.');
    }
    return data;
  }

  return {
    get: (path) => request(path, { method: 'GET' }),
    post: (path, body) => request(path, { method: 'POST', body }),
    patch: (path, body) => request(path, { method: 'PATCH', body }),
    del: (path) => request(path, { method: 'DELETE' }),
  };
}
