import { NextResponse } from "next/server";
import { getSingleProvider, AVAILABLE_PROVIDERS } from "@/model/providers/provider";

export async function GET() {
  const results = await Promise.allSettled(
    AVAILABLE_PROVIDERS.map((model) => getSingleProvider(model.id).healthCheck()),
  );

  const availableModels = AVAILABLE_PROVIDERS.filter((model, i) => {
    const result = results[i];
    if (result.status === "rejected") {
      const error = result.reason;
      console.log(
        `Model ${model.id} is not available:`,
        error instanceof Error ? error.message : error,
      );
      return false;
    }
    return true;
  });

  return NextResponse.json({ models: availableModels });
}
