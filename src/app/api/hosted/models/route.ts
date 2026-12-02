import { NextResponse } from "next/server";
import { apiError } from "@/lib/http";
import { pickerModels } from "@/lib/services/modelCatalog";
import { currentUser } from "@/lib/supabase/server";

// Model picker: allowlisted chat models Inference Providers serves now (list cached for 1 hour).
export async function GET() {
  const user = await currentUser();
  if (!user) return apiError(401, "unauthorized", "Sign in first");
  return NextResponse.json({ models: await pickerModels() }, { headers: { "Cache-Control": "private, max-age=300" } });
}
