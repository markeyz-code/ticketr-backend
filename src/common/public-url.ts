function isLocalUrl(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local')
    );
  } catch {
    return true;
  }
}

function base(value: string | undefined, fallback: string): string {
  let candidate = String(value || '').trim().replace(/\/+$/, '');
  if (!candidate || isLocalUrl(candidate)) candidate = fallback;
  if (candidate === 'https://ticketr.org' || candidate === 'http://ticketr.org') {
    candidate = 'https://www.ticketr.org';
  }
  return candidate;
}

function withPath(root: string, path: string): string {
  if (!path) return root;
  return `${root}${path.startsWith('/') ? path : `/${path}`}`;
}

export function publicFrontendUrl(path = ''): string {
  return withPath(base(process.env.FRONTEND_URL, 'https://www.ticketr.org'), path);
}

export function publicAdminUrl(path = ''): string {
  return withPath(base(process.env.ADMIN_URL, 'https://admin.ticketr.org'), path);
}

export function publicSuperAdminUrl(path = ''): string {
  return withPath(base(process.env.SUPER_ADMIN_URL, 'https://super-admin.ticketr.org'), path);
}
