type RouteHandler = (params: Record<string, string>) => void;

const routes = new Map<string, RouteHandler>();
let notFound: RouteHandler | null = null;

export function routerInit(onChange: () => void): void {
  window.addEventListener('hashchange', onChange);
}

export function route(path: string, handler: RouteHandler): void {
  routes.set(path, handler);
}

export function routeNotFound(handler: RouteHandler): void {
  notFound = handler;
}

export function navigate(path: string): void {
  location.hash = path;
}

export function dispatchRoute(): { path: string; params: Record<string, string> } {
  const raw = location.hash.replace(/^#/, '') || '/warehouse';
  const [pathPart, queryPart] = raw.split('?');
  const params: Record<string, string> = {};
  if (queryPart) {
    for (const pair of queryPart.split('&')) {
      const [k, v] = pair.split('=');
      if (k) params[decodeURIComponent(k)] = decodeURIComponent(v ?? '');
    }
  }
  const handler = routes.get(pathPart) ?? notFound;
  handler?.(params);
  return { path: pathPart, params };
}

export function currentPath(): string {
  return location.hash.replace(/^#/, '').split('?')[0] || '/warehouse';
}
