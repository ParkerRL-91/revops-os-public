export const USER_TYPES = ["rep", "sales_manager", "revops", "finance", "executive"] as const;

export type UserType = (typeof USER_TYPES)[number];

export const DEFAULT_USER_TYPE: UserType = "revops";

export const USER_TYPE_LABELS: Record<UserType, string> = {
  rep: "Sales rep",
  sales_manager: "Sales manager",
  revops: "RevOps",
  finance: "Finance",
  executive: "Executive",
};

export function isUserType(value: unknown): value is UserType {
  return typeof value === "string" && (USER_TYPES as readonly string[]).includes(value);
}

export function parseUserType(value: unknown): UserType | null {
  return isUserType(value) ? value : null;
}

/** The user type a newly created user gets: the org default when valid, else revops. */
export function resolveNewUserType(orgDefault: unknown): UserType {
  return isUserType(orgDefault) ? orgDefault : DEFAULT_USER_TYPE;
}
