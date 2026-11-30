// Layout of the staff screens: a sidebar with the name, "Casos", "Equipo"
// (admin only), the dark-mode switch and "Cerrar sesión"; stacked in one
// column on small screens. Hiding the link is not the control: the Equipo page
// and its actions check the role on the server.
import Link from "next/link";
import { InboxIcon, LogOutIcon, UsersIcon } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";

export function StaffShell({
  children,
  role,
  signOutAction,
}: {
  children: React.ReactNode;
  /** StaffRole (src/server/staff.ts, which components may not import); null while the page is still checking the caller: no admin links. */
  role: "admin" | "lector" | null;
  signOutAction: () => Promise<void>;
}) {
  return (
    <div className="flex min-h-full flex-1 flex-col md:flex-row">
      <aside className="flex flex-col gap-4 border-b border-sidebar-border bg-sidebar p-4 text-sidebar-foreground md:w-60 md:border-r md:border-b-0">
        <p className="text-lg/6 font-semibold">Mesa de ayuda</p>
        <nav aria-label="Principal" className="flex flex-col gap-1">
          <Button asChild variant="ghost" className="w-full justify-start bg-sidebar-accent text-sidebar-accent-foreground">
            <Link href="/inbox">
              <InboxIcon aria-hidden="true" />
              Casos
            </Link>
          </Button>
          {role === "admin" ? (
            <Button asChild variant="ghost" className="w-full justify-start">
              <Link href="/equipo">
                <UsersIcon aria-hidden="true" />
                Equipo
              </Link>
            </Button>
          ) : null}
        </nav>
        <div className="flex flex-col gap-1 md:mt-auto">
          <ThemeToggle />
          <form action={signOutAction}>
            <Button type="submit" variant="ghost" className="w-full justify-start">
              <LogOutIcon aria-hidden="true" />
              Cerrar sesión
            </Button>
          </form>
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col gap-6 p-4 md:p-8">{children}</main>
    </div>
  );
}
