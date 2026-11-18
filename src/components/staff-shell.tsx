// Layout of the staff screens: a sidebar with the name, "Casos", the dark-mode
// switch and "Cerrar sesión"; stacked in one column on small screens.
import Link from "next/link";
import { InboxIcon, LogOutIcon } from "lucide-react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";

export function StaffShell({
  children,
  signOutAction,
}: {
  children: React.ReactNode;
  signOutAction: () => Promise<void>;
}) {
  return (
    <div className="flex min-h-full flex-1 flex-col md:flex-row">
      <aside className="flex flex-col gap-4 border-b border-sidebar-border bg-sidebar p-4 text-sidebar-foreground md:w-60 md:border-r md:border-b-0">
        <p className="text-lg/6 font-semibold">Mesa de ayuda</p>
        <nav aria-label="Principal">
          <Button asChild variant="ghost" className="w-full justify-start bg-sidebar-accent text-sidebar-accent-foreground">
            <Link href="/inbox">
              <InboxIcon aria-hidden="true" />
              Casos
            </Link>
          </Button>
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
