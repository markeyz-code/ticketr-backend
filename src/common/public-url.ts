const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i;

function base(value: string | undefined, fallback: string): string {
  let candidate = String(value || '').trim().replace(/\/+$/, '');
  if (!candidate || LOCAL_URL.test(candidate)) candidate = fallback;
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
