"use client";

import { useEffect, useState, useCallback } from "react";
import { useSession } from "next-auth/react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/error-state";
import type { UserRole } from "@/types";
import { USER_TYPES, USER_TYPE_LABELS, type UserType } from "@/lib/auth/user-types";

interface TeamMember {
  id: string;
  email: string;
  name: string | null;
  role: UserRole;
  lastLoginAt: string | null;
}

const ROLE_OPTIONS: UserRole[] = ["admin", "manager", "viewer"];

export function TeamMembersTab() {
  const { data: session } = useSession();
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [userTypes, setUserTypes] = useState<Record<string, UserType>>({});
  const [defaultType, setDefaultType] = useState<UserType | null>(null);
  const [typeLoadError, setTypeLoadError] = useState<string | null>(null);

  const fetchMembers = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setTypeLoadError(null);
    try {
      const [usersRes, typesRes] = await Promise.all([
        fetch("/api/settings/users"),
        fetch("/api/settings/users/default-type"),
      ]);
      if (usersRes.ok) {
        const data = await usersRes.json();
        setMembers(data.users ?? []);
      } else {
        setLoadError("Could not load teammates.");
      }
      if (typesRes.ok) {
        const data = await typesRes.json();
        setUserTypes(data.userTypes ?? {});
        setDefaultType(data.defaultType ?? null);
      } else {
        setTypeLoadError("Could not load user types.");
      }
    } catch {
      setLoadError("Could not load teammates.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMembers();
  }, [fetchMembers]);

  const isAdmin = session?.role === "admin";

  const handleRoleChange = async (userId: string, role: UserRole) => {
    setError(null);
    setSavingId(userId);
    const previous = members;
    setMembers((prev) => prev.map((m) => (m.id === userId ? { ...m, role } : m)));

    try {
      const res = await fetch(`/api/settings/users/${userId}/role`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role }),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMembers(previous);
        setError(data.error ?? "Failed to update role");
      }
    } catch {
      setMembers(previous);
      setError("Failed to update role");
    } finally {
      setSavingId(null);
    }
  };

  const handleTypeChange = async (userId: string, userType: UserType) => {
    setError(null);
    setSavingId(userId);
    const previous = userTypes;
    setUserTypes((prev) => ({ ...prev, [userId]: userType }));
    try {
      const res = await fetch(`/api/settings/users/${userId}/type`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userType }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setUserTypes(previous);
        setError(data.error ?? "Failed to update user type");
      }
    } catch {
      setUserTypes(previous);
      setError("Failed to update user type");
    } finally {
      setSavingId(null);
    }
  };

  const handleDefaultTypeChange = async (next: UserType) => {
    setError(null);
    const previous = defaultType;
    setDefaultType(next);
    try {
      const res = await fetch("/api/settings/users/default-type", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ defaultType: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setDefaultType(previous);
        setError(data.error ?? "Failed to update the default user type");
      }
    } catch {
      setDefaultType(previous);
      setError("Failed to update the default user type");
    }
  };

  const typeSelectClass =
    "h-9 rounded-lg border border-border bg-surface px-3 text-sm text-foreground disabled:opacity-50";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Users className="h-4 w-4" /> Team Members
        </CardTitle>
        <CardDescription>
          {isAdmin
            ? "Manage teammate roles. Role changes are recorded in the audit log."
            : "View teammates and their roles. Only admins can change roles."}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <div className="rounded-md border border-red-500/30 bg-red-500/5 p-3 text-sm text-red-500">
            {error}
          </div>
        )}

        {typeLoadError && (
          <div className="flex items-center justify-between gap-3 rounded-md border border-red-500/30 bg-red-500/5 p-3 text-sm text-red-500">
            {typeLoadError}
            <Button type="button" variant="outline" size="sm" onClick={fetchMembers}>
              Retry
            </Button>
          </div>
        )}

        <div className="rounded-md border border-border bg-surface p-3 text-sm">
          <p className="font-medium">User types</p>
          <p className="mt-1 text-xs text-muted-foreground">
            A user type describes what a person does (sales rep, sales manager, RevOps, finance or executive) and
            shapes the menu they see. It is separate from the role, which controls what they can change. A change
            applies the next time that person loads a page.
          </p>
          {defaultType && (
            <div className="mt-3 flex items-center gap-2">
              <label htmlFor="default-user-type" className="text-xs text-muted-foreground">
                Type for new users
              </label>
              {isAdmin ? (
                <select
                  id="default-user-type"
                  value={defaultType}
                  onChange={(e) => handleDefaultTypeChange(e.target.value as UserType)}
                  className={typeSelectClass}
                >
                  {USER_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {USER_TYPE_LABELS[t]}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-sm text-foreground-secondary">{USER_TYPE_LABELS[defaultType]}</span>
              )}
            </div>
          )}
        </div>

        {loading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : loadError ? (
          <ErrorState title="Teammates could not be loaded" message={loadError} onRetry={fetchMembers} />
        ) : members.length === 0 ? (
          <p className="text-sm text-muted-foreground">No teammates found</p>
        ) : (
          <div className="space-y-2">
            {members.map((member) => (
              <div
                key={member.id}
                className="flex items-center justify-between rounded-md border border-border p-3"
              >
                <div>
                  <p className="text-sm font-medium">{member.name || member.email}</p>
                  <p className="text-xs text-muted-foreground">{member.email}</p>
                  {member.lastLoginAt && (
                    <p className="text-xs text-muted-foreground">
                      Last login {new Date(member.lastLoginAt).toLocaleDateString()}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                {typeLoadError ? null : isAdmin ? (
                  <select
                    aria-label={`User type for ${member.name || member.email}`}
                    value={userTypes[member.id] ?? "revops"}
                    disabled={savingId === member.id}
                    onChange={(e) => handleTypeChange(member.id, e.target.value as UserType)}
                    className={typeSelectClass}
                  >
                    {USER_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {USER_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm text-foreground-secondary">
                    {USER_TYPE_LABELS[userTypes[member.id] ?? "revops"]}
                  </span>
                )}
                {isAdmin ? (
                  <select
                    aria-label={`Role for ${member.name || member.email}`}
                    value={member.role}
                    disabled={savingId === member.id}
                    onChange={(e) => handleRoleChange(member.id, e.target.value as UserRole)}
                    className="h-9 rounded-lg border border-border bg-surface px-3 text-sm text-foreground capitalize disabled:opacity-50"
                  >
                    {ROLE_OPTIONS.map((role) => (
                      <option key={role} value={role} className="capitalize">
                        {role}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-sm capitalize text-foreground-secondary">{member.role}</span>
                )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
