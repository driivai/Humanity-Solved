import { skillJson } from "@/lib/skill";

// GET /skill.json: skill metadata (name, semver version, URLs, and the auth methods available here).
export async function GET() {
  return Response.json(skillJson(), { headers: { "cache-control": "public, max-age=3600, s-maxage=3600" } });
}
