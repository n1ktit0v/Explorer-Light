export function isJsonNavigationApiProbe(headers, pathname) {
  if (pathname !== '/api/v1/status' && !pathname.startsWith('/api/block/') && !pathname.startsWith('/api/tx/')) return false;
  const header = name => String(headers?.[name] || '').trim().toLowerCase();
  return header('accept') === 'application/json'
    && header('sec-fetch-site') === 'none'
    && header('sec-fetch-mode') === 'navigate'
    && header('sec-fetch-dest') === 'document';
}
