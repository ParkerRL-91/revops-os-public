import { redirect } from "next/navigation";

export default function LoginPage() {
  // Skip login gate — go straight to the dashboard.
  // HubSpot connection is managed from Settings > Integrations.
  redirect("/pipeline");
}
