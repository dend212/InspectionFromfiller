import { redirect } from "next/navigation";
import { getUserRole } from "@/lib/supabase/auth-helpers";
import { createClient } from "@/lib/supabase/server";
import { NewInspectionClient } from "./new-inspection-client";

/** The role is read here, on the server, from the session; the client only uses it for wording and layout */
export default async function NewInspectionPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const role = await getUserRole(supabase);
  return <NewInspectionClient role={role} />;
}
