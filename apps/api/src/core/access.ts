import { RequestMethod, SetMetadata, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';
import type { AdminPermission as AdminPermissionName, Permission } from '@setubandh/shared';

// Who may call a route (rule 3). Every route declares exactly one of these; a test walks all routes.

export const IS_PUBLIC = 'access:public';
export const IS_USER_SCOPED = 'access:user-scoped';
export const REQUIRED_PERMISSIONS = 'access:permissions';
export const ADMIN_PERMISSIONS_KEY = 'access:admin-permissions';

/** No access token needed (signup, login, health, webhooks). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Signed in, but not acting inside a workspace (/v1/me, the workspace list, accepting an invite). */
export const UserScoped = () => SetMetadata(IS_USER_SCOPED, true);
/**
 * Workspace route: needs `X-Workspace-Id`, an active membership and every listed permission.
 * With no arguments, any member of the workspace may call it.
 */
export const RequirePermission = (...permissions: Permission[]) =>
  SetMetadata(REQUIRED_PERMISSIONS, permissions);

/**
 * Admin lite route (M1-30): the platform admin realm only. Tenant tokens are refused here and the
 * tenant guards stand aside; the admin guard checks the admin token and each listed permission.
 */
export const AdminPermission = (...permissions: AdminPermissionName[]) =>
  SetMetadata(ADMIN_PERMISSIONS_KEY, permissions);

export type RouteAccess = 'public' | 'user' | 'workspace' | 'admin' | 'undeclared';

export interface RouteInfo {
  controller: string;
  handler: string;
  /** HTTP method, upper case (GET, POST, ...). */
  method: string;
  /** Full path with the `/v1` prefix and `:params`, e.g. `/v1/members/:id`. */
  path: string;
  access: RouteAccess;
}

const join = (...parts: (string | undefined)[]) =>
  '/' +
  parts
    .flatMap((p) => (p ?? '').split('/'))
    .filter(Boolean)
    .join('/');

/**
 * Every HTTP route of the app with how it declares access. Used by the rule 3 guard test and the
 * tenant isolation suite, so new routes are covered without anyone listing them.
 */
export function describeRouteAccess(app: INestApplication, prefix = 'v1'): RouteInfo[] {
  const reflector = new Reflector();
  const routes: RouteInfo[] = [];
  for (const module of app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const type = wrapper.metatype as (new (...args: never[]) => unknown) | undefined;
      if (!type || typeof type !== 'function') continue;
      const proto = type.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(proto)) {
        const handler = proto[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue; // not a route
        const targets = [handler, type];
        const access: RouteAccess = reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)
          ? 'public'
          : reflector.getAllAndOverride<boolean>(IS_USER_SCOPED, targets)
            ? 'user'
            : reflector.getAllAndOverride<Permission[]>(REQUIRED_PERMISSIONS, targets)
              ? 'workspace'
              : reflector.getAllAndOverride<AdminPermissionName[]>(ADMIN_PERMISSIONS_KEY, targets)
                ? 'admin'
                : 'undeclared';
        const method =
          RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number] ?? 'UNKNOWN';
        const base = Reflect.getMetadata(PATH_METADATA, type) as string | undefined;
        const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
        // Health (M1-03), provider webhooks (M1-15) and Admin lite (M1-30) stay outside /v1.
        const unversioned =
          base === 'health' || base?.startsWith('webhooks') || base?.startsWith('admin');
        const path = unversioned ? join(base, sub) : join(prefix, base, sub);
        routes.push({ controller: type.name, handler: name, method, path, access });
      }
    }
  }
  return routes;
}
