"use client";

import { Monitor, Moon, Sun, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { usePageHeader, useWorkspace } from "@/components/workspace/WorkspaceProvider";
import { ApiError, apiDelete } from "@/lib/api";
import { cn } from "@/lib/utils";

export default function SettingsPage() {
  const router = useRouter();
  const { user } = useWorkspace();
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  usePageHeader([{ label: "Home", href: "/home" }, { label: "Settings" }]);

  async function handleDeleteAccount(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setDeleting(true);

    try {
      await apiDelete<void>("/auth/account", { password }, { redirectOn401: false });
      setDialogOpen(false);
      toast.success("Account deleted");
      router.push("/login");
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Unable to delete account.");
    } finally {
      setDeleting(false);
    }
  }

  const themeOptions = [
    { id: "light", label: "Light", Icon: Sun },
    { id: "dark", label: "Dark", Icon: Moon },
    { id: "system", label: "System", Icon: Monitor },
  ] as const;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-lg font-semibold tracking-tight">Settings</h1>

      <section className="space-y-3 rounded-[14px] border border-border bg-card p-5">
        <h2 className="text-[12.5px] font-semibold text-muted-foreground">Account</h2>
        <div className="flex items-center justify-between text-[13px]">
          <span className="text-muted-foreground">Email</span>
          <span className="font-medium text-foreground">{user?.email ?? "Unknown"}</span>
        </div>
      </section>

      <section className="space-y-3 rounded-[14px] border border-border bg-card p-5">
        <h2 className="text-[12.5px] font-semibold text-muted-foreground">Appearance</h2>
        <div className="grid grid-cols-3 gap-2 rounded-[10px] bg-muted p-1">
          {themeOptions.map(({ id, label, Icon }) => {
            const active = mounted && theme === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setTheme(id)}
                className={cn(
                  "flex items-center justify-center gap-2 rounded-[8px] px-3 py-2 text-[13px] transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-card font-semibold text-foreground shadow-[inset_3px_0_0_var(--brand)]"
                    : "font-medium text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <Icon className="size-3.5" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="space-y-3 rounded-[14px] border border-destructive/40 bg-card p-5">
        <h2 className="text-[12.5px] font-semibold text-destructive">Danger zone</h2>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            Permanently remove account, folders, documents, and chats.
          </p>
          <AlertDialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <AlertDialogTrigger asChild>
              <Button variant="destructive" size="sm">
                <Trash2 className="size-3.5" />
                Delete account
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Delete account permanently?</AlertDialogTitle>
                <AlertDialogDescription>
                  Enter your current password to confirm.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <form onSubmit={handleDeleteAccount} className="space-y-4">
                {error ? (
                  <p role="alert" className="text-[13px] text-destructive">
                    {error}
                  </p>
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor="delete-account-password">Password</Label>
                  <Input
                    id="delete-account-password"
                    type="password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
                <AlertDialogFooter>
                  <AlertDialogCancel
                    disabled={deleting}
                    onClick={() => {
                      setPassword("");
                      setError(null);
                    }}
                  >
                    Cancel
                  </AlertDialogCancel>
                  <Button type="submit" variant="destructive" size="sm" disabled={deleting}>
                    {deleting ? "Deleting…" : "Confirm delete"}
                  </Button>
                </AlertDialogFooter>
              </form>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </section>
    </div>
  );
}
