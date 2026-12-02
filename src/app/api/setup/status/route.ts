import { getHubSpotCredentials } from "@/lib/auth/credentials";

export async function GET() {
  const creds = await getHubSpotCredentials();
  return Response.json({ configured: !!creds });
}
