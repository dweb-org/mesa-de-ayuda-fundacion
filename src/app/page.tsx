import { redirect } from "next/navigation";

// The proxy sends "/" to /inbox or, when signed out, to /login.
export default function Home() {
  redirect("/inbox");
}
