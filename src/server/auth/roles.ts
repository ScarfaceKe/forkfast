// Role definitions and permission checks for restaurant team members.
// Platform administrator roles are defined in admin.ts (owner/admin/viewer).
// Restaurant membership is always scoped to one restaurant_id.

import { first } from '../db/client'

export type RestaurantRole = 'owner' | 'manager' | 'staff' | 'kitchen' | 'delivery'

export const RESTAURANT_ROLES: RestaurantRole[] = ['owner', 'manager', 'staff', 'kitchen', 'delivery']

export function isRestaurantRole(value: unknown): value is RestaurantRole {
  return typeof value === 'string' && RESTAURANT_ROLES.includes(value as RestaurantRole)
}

export type RestaurantPermission =
  | 'business.read'
  | 'business.update'
  | 'menu.read'
  | 'menu.update'
  | 'orders.read'
  | 'orders.update'
  | 'orders.kitchen'
  | 'orders.delivery'
  | 'staff.manage'
  | 'payments.manage'
  | 'billing.manage'

const MATRIX: Record<RestaurantRole, RestaurantPermission[]> = {
  owner: [
    'business.read', 'business.update', 'menu.read', 'menu.update', 'orders.read', 'orders.update',
    'orders.kitchen', 'orders.delivery', 'staff.manage', 'payments.manage', 'billing.manage',
  ],
  manager: ['business.read', 'business.update', 'menu.read', 'menu.update', 'orders.read', 'orders.update', 'orders.kitchen', 'orders.delivery', 'staff.manage'],
  staff: ['business.read', 'menu.read', 'orders.read', 'orders.update'],
  kitchen: ['menu.read', 'orders.read', 'orders.kitchen'],
  delivery: ['orders.read', 'orders.delivery'],
}

export function hasRestaurantPermission(role: RestaurantRole, permission: RestaurantPermission): boolean {
  return MATRIX[role]?.includes(permission) ?? false
}

export interface RestaurantMember {
  id: string
  restaurantId: string
  userRef: string
  role: RestaurantRole
  status: 'active' | 'suspended'
}

export async function getRestaurantMember(db: D1Database, restaurantId: string, userRef: string): Promise<RestaurantMember | null> {
  const row = await first<any>(
    db,
    "SELECT * FROM restaurant_members WHERE restaurant_id = ? AND user_ref = ? AND status = 'active' LIMIT 1",
    restaurantId,
    userRef,
  )
  if (!row) return null
  return { id: row.id, restaurantId: row.restaurant_id, userRef: row.user_ref, role: row.role, status: row.status }
}

/**
 * Checks membership and permission for one restaurant. A membership in another
 * restaurant never grants access here, even if the role is the same.
 */
export async function authorizeRestaurantAction(
  db: D1Database,
  restaurantId: string,
  userRef: string,
  permission: RestaurantPermission,
): Promise<boolean> {
  const member = await getRestaurantMember(db, restaurantId, userRef)
  if (!member) return false
  return hasRestaurantPermission(member.role, permission)
}
